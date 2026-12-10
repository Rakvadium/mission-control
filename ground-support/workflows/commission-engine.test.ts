import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChecklistItem } from "../studio/commission.ts";
import {
  type CommissionCrewOutput,
  type CommissionOp,
  type CommissionOutcome,
  commissionProgram,
  type FinishResult,
  type PreparedWorktree,
  type PushPrResult,
} from "./commission-engine.ts";
import { COMMISSION_SCHEMA } from "./schemas.ts";

const WORKTREE: PreparedWorktree = {
  worktreePath: "/docks/site-upkeep-commission-site",
  branch: "upkeep/commission-site",
  baseBranch: "dev",
  repository: "owner/site",
  clonePath: "/repos/site",
};

const CREW_OUT: CommissionCrewOutput = {
  summary: "Added cases script, CI build + gitleaks jobs, and verify-site skill.",
  catalog: {
    env: ["CHROME"],
    testPaths: ["tests/**"],
    setup: [{ name: "install", argv: ["bun", "install"], timeoutMs: 300000 }],
    checks: [
      { name: "secret-scan", argv: ["gitleaks", "git", "."], timeoutMs: 120000, cases: null },
      { name: "unit-tests", argv: ["bun", "test"], timeoutMs: 300000, cases: ["bun", "scripts/test-case.ts"] },
    ],
  },
  requiredChecks: ["Checks", "Secret scan"],
  reportMarkdown: "## Commits\n- added verify skill",
};

const PASSING_CHECKLIST: ChecklistItem[] = [
  { id: "repository", label: "Local clone", ok: true, detail: "ok", fix: "" },
  { id: "base-branch", label: "Base branch", ok: true, detail: "ok", fix: "" },
  { id: "branch-protection", label: "Branch protection", ok: true, detail: "ok", fix: "" },
  { id: "ci-workflow", label: "CI workflow", ok: true, detail: "ok", fix: "" },
  { id: "secret-scan", label: "Secret scan", ok: true, detail: "ok", fix: "" },
  { id: "verify-skill", label: "Verify skill", ok: true, detail: "ok", fix: "" },
  { id: "catalog-entry", label: "Catalog entry", ok: true, detail: "ok", fix: "" },
];

const FAILING_CHECKLIST: ChecklistItem[] = [
  { id: "repository", label: "Local clone", ok: true, detail: "ok", fix: "" },
  { id: "base-branch", label: "Base branch", ok: true, detail: "ok", fix: "" },
  { id: "branch-protection", label: "Branch protection", ok: false, detail: "unprotected", fix: "" },
  { id: "verify-skill", label: "Verify skill", ok: false, detail: "missing", fix: "" },
  { id: "catalog-entry", label: "Catalog entry", ok: false, detail: "empty", fix: "" },
];

type Handler = (op: CommissionOp) => unknown;

function runProgram(handler: Handler, station = "site"): { outcome: CommissionOutcome; ops: CommissionOp[] } {
  const gen = commissionProgram({ station }, "/mc");
  const ops: CommissionOp[] = [];
  let input: unknown = undefined;
  while (true) {
    const next = gen.next(input);
    if (next.done) return { outcome: next.value, ops };
    ops.push(next.value);
    input = handler(next.value);
  }
}

describe("commission-engine", () => {
  it("runs happy path through Crew, push/PR, Hold Approve & Commission, finish, and cleanup", () => {
    const { outcome, ops } = runProgram((op) => {
      switch (op.op) {
        case "inspect":
          return FAILING_CHECKLIST;
        case "prepare-worktree":
          return WORKTREE;
        case "start-thread":
          return { threadId: "crew-1", output: CREW_OUT, text: CREW_OUT.reportMarkdown };
        case "push-pr":
          return {
            ok: true,
            prNumber: 42,
            prUrl: "https://github.com/owner/site/pull/42",
            headSha: "abc1234",
            commits: [{ sha: "abc1234", subject: "Add verify skill" }],
          } satisfies PushPrResult;
        case "ask":
          assert.equal(op.kind, "commission");
          assert.equal(op.links?.[0]?.url, "https://github.com/owner/site/pull/42");
          return { choice: "Approve & Commission" };
        case "finish-commissioning":
          assert.equal(op.prNumber, 42);
          assert.equal(op.headSha, "abc1234");
          assert.deepEqual(op.requiredChecks, ["Checks", "Secret scan"]);
          return { ok: true, on: "2026-12-09", checklist: PASSING_CHECKLIST } satisfies FinishResult;
        default:
          return true;
      }
    });

    assert.equal(outcome.outcome, "commissioned");
    assert.equal(outcome.prUrl, "https://github.com/owner/site/pull/42");
    assert.ok(ops.some((o) => o.op === "add-project"));
    assert.ok(ops.some((o) => o.op === "remove-project"));
    assert.ok(ops.some((o) => o.op === "cleanup"));
  });

  it("commissions directly without spawning Crew when all 7 checks already pass", () => {
    const { outcome, ops } = runProgram((op) => {
      if (op.op === "inspect") return PASSING_CHECKLIST;
      if (op.op === "direct-commission") return { ok: true, on: "2026-12-09", checklist: PASSING_CHECKLIST };
      return true;
    });
    assert.equal(outcome.outcome, "commissioned");
    assert.equal(ops.some((o) => o.op === "prepare-worktree" || o.op === "start-thread"), false);
  });

  it("blocks early without creating a worktree when local clone or base branch fails", () => {
    const { outcome, ops } = runProgram((op) => {
      if (op.op === "inspect") {
        return [
          { id: "repository", label: "Local clone", ok: false, detail: "missing path", fix: "" },
          ...FAILING_CHECKLIST.slice(1),
        ];
      }
      return true;
    });
    assert.equal(outcome.outcome, "blocked");
    assert.match(outcome.detail, /missing path/);
    assert.equal(ops.some((o) => o.op === "prepare-worktree"), false);
  });

  it("loops back to the same Crew thread on Request changes and updates the existing PR", () => {
    let asks = 0;
    let pushes = 0;
    const { outcome, ops } = runProgram((op) => {
      switch (op.op) {
        case "inspect":
          return FAILING_CHECKLIST;
        case "prepare-worktree":
          return WORKTREE;
        case "start-thread":
          return { threadId: "crew-1", output: CREW_OUT, text: "first" };
        case "send-thread":
          assert.equal(op.threadId, "crew-1");
          assert.match(op.prompt, /add lint check/);
          return { threadId: "crew-1", output: CREW_OUT, text: "second" };
        case "push-pr":
          pushes++;
          if (pushes === 2) assert.equal(op.prNumber, 42);
          return { ok: true, prNumber: 42, prUrl: "https://github.com/owner/site/pull/42", headSha: `sha-${pushes}`, commits: [] };
        case "ask":
          asks++;
          return asks === 1 ? { choice: "Request changes", reason: "add lint check" } : { choice: "Approve & Commission" };
        case "finish-commissioning":
          assert.equal(op.headSha, "sha-2");
          return { ok: true, on: "2026-12-09", checklist: PASSING_CHECKLIST };
        default:
          return true;
      }
    });

    assert.equal(outcome.outcome, "commissioned");
    assert.equal(pushes, 2);
    assert.equal(asks, 2);
    assert.equal(ops.filter((o) => o.op === "send-thread").length, 1);
  });

  it("surfaces a retryable Hold on push failure and lets Crew fix before retrying", () => {
    let pushes = 0;
    let asks = 0;
    const { outcome, ops } = runProgram((op) => {
      switch (op.op) {
        case "inspect":
          return FAILING_CHECKLIST;
        case "prepare-worktree":
          return WORKTREE;
        case "start-thread":
        case "send-thread":
          return { threadId: "crew-1", output: CREW_OUT, text: "ok" };
        case "push-pr":
          pushes++;
          if (pushes === 1) return { ok: false, error: "gitleaks found 1 secret" };
          return { ok: true, prNumber: 7, prUrl: "https://github.com/owner/site/pull/7", headSha: "clean1", commits: [] };
        case "ask":
          asks++;
          if (asks === 1) return { choice: "Send Crew to fix", reason: "remove dummy key" };
          return { choice: "Approve & Commission" };
        case "finish-commissioning":
          return { ok: true, on: "2026-12-09", checklist: PASSING_CHECKLIST };
        default:
          return true;
      }
    });

    assert.equal(outcome.outcome, "commissioned");
    assert.equal(pushes, 2);
    assert.equal(ops.filter((o) => o.op === "send-thread").length, 1);
  });

  it("re-prompts the Commission Hold when finish-commissioning fails transiently instead of aborting", () => {
    let finAttempts = 0;
    let asks = 0;
    const { outcome } = runProgram((op) => {
      switch (op.op) {
        case "inspect":
          return FAILING_CHECKLIST;
        case "prepare-worktree":
          return WORKTREE;
        case "start-thread":
          return { threadId: "crew-1", output: CREW_OUT, text: "ok" };
        case "push-pr":
          return { ok: true, prNumber: 9, prUrl: "https://github.com/owner/site/pull/9", headSha: "sha1", commits: [] };
        case "ask":
          asks++;
          if (asks === 2) assert.match(op.title, /CI checks still pending/);
          return { choice: "Approve & Commission" };
        case "finish-commissioning":
          finAttempts++;
          if (finAttempts === 1) return { ok: false, error: "CI checks still pending" };
          return { ok: true, on: "2026-12-09", checklist: PASSING_CHECKLIST };
        default:
          return true;
      }
    });

    assert.equal(outcome.outcome, "commissioned");
    assert.equal(finAttempts, 2);
    assert.equal(asks, 2);
  });

  it("cleans up project, worktree, and branch on Abort at the Hold", () => {
    const { outcome, ops } = runProgram((op) => {
      switch (op.op) {
        case "inspect":
          return FAILING_CHECKLIST;
        case "prepare-worktree":
          return WORKTREE;
        case "start-thread":
          return { threadId: "crew-1", output: CREW_OUT, text: "ok" };
        case "push-pr":
          return { ok: true, prNumber: 9, prUrl: "https://github.com/owner/site/pull/9", headSha: "sha1", commits: [] };
        case "ask":
          return { choice: "Abort", reason: "not ready yet" };
        default:
          return true;
      }
    });

    assert.equal(outcome.outcome, "aborted");
    assert.equal(outcome.detail, "not ready yet");
    assert.ok(ops.some((o) => o.op === "remove-project"));
    assert.ok(ops.some((o) => o.op === "cleanup"));
  });

  it("COMMISSION_SCHEMA satisfies strict JSON Schema rules", () => {
    const checkStrict = (node: unknown, path: string): void => {
      if (!node || typeof node !== "object") return;
      const obj = node as Record<string, unknown>;
      assert.equal("minItems" in obj, false, `${path} uses unsupported minItems`);
      assert.equal("minimum" in obj, false, `${path} uses unsupported minimum`);
      if (obj.type === "object" && obj.properties && typeof obj.properties === "object") {
        const keys = Object.keys(obj.properties as Record<string, unknown>).sort();
        const req = Array.isArray(obj.required) ? [...(obj.required as string[])].sort() : [];
        assert.deepEqual(req, keys, `${path} must list every property in required`);
        assert.equal(obj.additionalProperties, false, `${path} must set additionalProperties: false`);
        for (const [k, v] of Object.entries(obj.properties as Record<string, unknown>)) checkStrict(v, `${path}.${k}`);
      }
      if (obj.items) checkStrict(obj.items, `${path}[]`);
      if (Array.isArray(obj.anyOf)) obj.anyOf.forEach((v, i) => checkStrict(v, `${path}.anyOf[${i}]`));
    };
    checkStrict(COMMISSION_SCHEMA, "COMMISSION_SCHEMA");
  });
});
