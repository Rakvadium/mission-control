import assert from "node:assert/strict";
import { test } from "node:test";
import type { PinnedStation, Profile } from "../runner/catalog.ts";
import { DEFAULT_HOLDS } from "../runner/policy.ts";
import type { MissionStatus, Stage } from "../runner/status.ts";
import { type AskAnswer, buildDockArgs, buildReviewRequest, type DockedInfo, type McResult, missionProgram, type MissionOutcome, type MissionPayload, type WorkflowOp } from "./engine.ts";
import { COMMIT_SCHEMA, PLAN_SCHEMA, REPRODUCE_SCHEMA, VERDICT_SCHEMA } from "./schemas.ts";

function makeDocked(over: {
  profile?: Partial<Profile>;
  station?: Partial<PinnedStation>;
} = {}): DockedInfo {
  const profile: Profile = {
    name: "bug-fix",
    digest: "sha256:p",
    retryBudget: 3,
    gates: ["reproduce", "fix"],
    plan: true,
    review: "single",
    holds: DEFAULT_HOLDS,
    ...over.profile,
  };
  const station: PinnedStation = {
    name: "site",
    digest: "sha256:s",
    repository: "owner/site",
    path: "/stations/site",
    baseBranch: "main",
    env: [],
    testPaths: ["**/*.test.ts"],
    protectedPaths: ["config/**"],
    setup: [],
    checks: [],
    sim: false,
    ...over.station,
  };
  return {
    dock: { missionId: "m-1", station: station.name, stationPath: station.path, path: "/docks/site-m-1", branch: "mission/m-1", baseSha: "b".repeat(40) },
    profile,
    station,
    kickoff: ["Read /mc/modules/roles/crew.md before anything else.", "Mission: m-1"],
  };
}

function fakeStatus(stage: Stage, over: Partial<MissionStatus> = {}): MissionStatus {
  return {
    missionId: "m-1",
    station: "site",
    profile: "bug-fix",
    gates: [],
    review: "single",
    holds: DEFAULT_HOLDS,
    stage,
    needsYou: false,
    detail: "",
    head: "a".repeat(40),
    scopeLockId: 1,
    pullRequest: 7,
    workflowRunId: "run-1",
    threads: { crew: "thread-crew" },
    pips: { go: "pending" },
    budget: { charged: 0, retryBudget: 3, attempts: 0, ceiling: 9, reviewRounds: 0, reviewLimit: 2 },
    lastAttempt: undefined,
    landed: undefined,
    kit: undefined,
    ...over,
  };
}

function runProgram(
  payload: MissionPayload,
  handlers: {
    docked: DockedInfo;
    statuses: Stage[];
    mc?: (argv: readonly string[]) => McResult;
    startThread?: (role: string, prompt: string) => { threadId: string; output?: unknown; text: string };
    sendThread?: (threadId: string, prompt: string) => { threadId: string; output?: unknown; text: string };
    ask?: (op: Extract<WorkflowOp, { readonly op: "ask" }>) => AskAnswer;
  },
): { outcome: MissionOutcome; ops: WorkflowOp[] } {
  const ops: WorkflowOp[] = [];
  const statuses = [...handlers.statuses];
  const gen = missionProgram(payload, "/mc", "/records");
  let value: unknown = undefined;
  while (true) {
    const step = gen.next(value);
    if (step.done) return { outcome: step.value, ops };
    const op = step.value;
    ops.push(op);
    switch (op.op) {
      case "title":
      case "add-project":
      case "remove-project":
      case "write-report":
        value = true;
        break;
      case "dock":
        value = handlers.docked;
        break;
      case "status":
        value = fakeStatus(statuses.shift() ?? "push");
        break;
      case "mc":
        value = handlers.mc ? handlers.mc(op.argv) : { exitCode: 0, stdout: "ok" };
        break;
      case "start-thread":
        value = handlers.startThread ? handlers.startThread(op.role, op.prompt) : { threadId: `t-${op.role}`, output: { allowedFiles: ["app/a.ts"], summary: "ok" }, text: "" };
        break;
      case "send-thread":
        value = handlers.sendThread ? handlers.sendThread(op.threadId, op.prompt) : { threadId: op.threadId, output: { summary: "committed" }, text: "" };
        break;
      case "write-verdict":
        value = `/flight-records/m-1/review-verdict-${op.round}.json`;
        break;
      case "ask":
        value = handlers.ask ? handlers.ask(op) : { choice: "Approve" };
        break;
    }
  }
}

test("quick-fix with low-risk auto policies flies end-to-end with zero human Holds and zero Review threads", () => {
  const docked = makeDocked({
    profile: {
      name: "quick-fix",
      gates: ["verify"],
      plan: false,
      review: "none",
      holds: { preLaunch: "auto-if-low-risk", land: "auto-if-low-risk", lowRisk: { maxFiles: 3, maxLines: 40 } },
    },
  });
  const { outcome, ops } = runProgram(
    { missionId: "m-1", station: "site", briefPath: "/brief.md", profile: "quick-fix", allowedFiles: ["docs/readme.md"] },
    { docked, statuses: ["verify", "push", "push", "awaiting-go"] },
  );

  assert.equal(outcome.outcome, "landed");
  assert.equal(ops.filter((o) => o.op === "ask").length, 0);
  assert.equal(ops.filter((o) => o.op === "start-thread" && o.role === "reviewer").length, 0);
  assert.ok(ops.some((o) => o.op === "mc" && o.argv.join(" ") === "land m-1 --auto"));
  assert.ok(ops.some((o) => o.op === "mc" && o.argv.join(" ") === "recover m-1 landed"));
  assert.ok(ops.some((o) => o.op === "remove-project"));
});

test("quick-fix escalates to a Land Hold when mc land --auto trips blast-radius limits, then lands on Go", () => {
  const docked = makeDocked({
    profile: {
      name: "quick-fix",
      gates: ["verify"],
      plan: false,
      review: "none",
      holds: { preLaunch: "never", land: "auto-if-low-risk", lowRisk: { maxFiles: 3, maxLines: 40 } },
    },
  });
  const asks: string[] = [];
  const { outcome, ops } = runProgram(
    { missionId: "m-1", station: "site", briefPath: "/brief.md", profile: "quick-fix", allowedFiles: ["config/prod.json"] },
    {
      docked,
      statuses: ["verify", "push", "push", "awaiting-go"],
      mc: (argv) => (argv[0] === "land" && argv.includes("--auto") ? { exitCode: 4, stdout: "hold: touched protected path(s): config/prod.json" } : { exitCode: 0, stdout: "ok" }),
      ask: (op) => {
        asks.push(`${op.kind}: ${op.title}`);
        return { choice: "Go" };
      },
    },
  );

  assert.equal(outcome.outcome, "landed");
  assert.equal(asks.length, 1);
  assert.match(asks[0] ?? "", /touched protected path\(s\): config\/prod\.json/);
  assert.ok(ops.some((o) => o.op === "mc" && o.argv.join(" ") === "land m-1 --go"));
});

test("bug-fix runs pre-launch approval, Reproduce, Fix, Review recycle, Land Go and Recovery", () => {
  let reviewAttempts = 0;
  const crewPrompts: string[] = [];
  const { outcome, ops } = runProgram(
    { missionId: "m-1", station: "site", briefPath: "/brief.md", profile: "bug-fix" },
    {
      docked: makeDocked(),
      statuses: ["reproduce", "fix", "push", "push", "fix", "push", "push", "awaiting-go"],
      startThread: (role) => {
        if (role === "reviewer") {
          reviewAttempts += 1;
          return {
            threadId: `t-rev-${reviewAttempts}`,
            output: reviewAttempts === 1
              ? { sha: "a".repeat(40), verdict: "request-changes", blocking: [{ summary: "misses empty input", file: "app/a.ts" }], nonBlocking: [] }
              : { sha: "a".repeat(40), verdict: "approve", blocking: [], nonBlocking: [] },
            text: "",
          };
        }
        return { threadId: "t-crew", output: { allowedFiles: ["app/**", "tests/**"], summary: "plan" }, text: "" };
      },
      sendThread: (threadId, prompt) => {
        crewPrompts.push(prompt);
        return prompt.includes("reproduction/predicate")
          ? { threadId, output: { check: "unit", file: "tests/a.test.ts", name: "repro", summary: "added repro" }, text: "" }
          : { threadId, output: { summary: "fixed" }, text: "" };
      },
      mc: (argv) => (argv[0] === "review" && reviewAttempts === 1 ? { exitCode: 1, stdout: "refused" } : { exitCode: 0, stdout: "ok" }),
      ask: (op) => ({ choice: op.kind === "pre-launch" ? "Approve" : "Go" }),
    },
  );

  assert.equal(outcome.outcome, "landed");
  assert.equal(reviewAttempts, 2);
  assert.ok(crewPrompts.some((p) => p.includes("misses empty input")));
  assert.ok(ops.some((o) => o.op === "mc" && o.argv.includes("--check") && o.argv.includes("unit")));
  assert.ok(ops.some((o) => o.op === "mc" && o.argv.join(" ") === "attach m-1 --role crew --thread t-crew"));
});

test("Sim Station stops after final gate, skips push/review/land, and recovers with discard", () => {
  const { outcome, ops } = runProgram(
    { missionId: "m-1", station: "sim-station", briefPath: "/brief.md", profile: "bug-fix" },
    {
      docked: makeDocked({ station: { sim: true }, profile: { holds: { preLaunch: "never", land: "always", lowRisk: { maxFiles: 3, maxLines: 40 } } } }),
      statuses: ["reproduce", "fix", "push", "push"],
      sendThread: (threadId, prompt) =>
        prompt.includes("reproduction/predicate")
          ? { threadId, output: { check: "test", file: "test/a.test.js", name: "case", summary: "repro" }, text: "" }
          : { threadId, output: { summary: "fix" }, text: "" },
    },
  );

  assert.equal(outcome.outcome, "sim-passed");
  assert.equal(ops.some((o) => o.op === "mc" && ["push", "review", "land"].includes(o.argv[0] ?? "")), false);
  assert.ok(ops.some((o) => o.op === "mc" && o.argv.join(" ") === "recover m-1 discard"));
});

test("rejecting pre-launch aborts cleanly and discards without running any gate", () => {
  const { outcome, ops } = runProgram(
    { missionId: "m-1", station: "site", briefPath: "/brief.md" },
    {
      docked: makeDocked(),
      statuses: [],
      ask: () => ({ choice: "Reject", reason: "wrong files" }),
    },
  );

  assert.equal(outcome.outcome, "aborted");
  assert.match(outcome.detail, /wrong files/);
  assert.equal(ops.some((o) => o.op === "mc" && o.argv[0] === "submit"), false);
  assert.ok(ops.some((o) => o.op === "mc" && o.argv.join(" ") === "recover m-1 discard"));
});

test("Safe Mode gate exit escalates to a Hold and aborts cleanly when not retried", () => {
  const { outcome } = runProgram(
    { missionId: "m-1", station: "site", briefPath: "/brief.md", profile: "quick-fix", allowedFiles: ["app/a.ts"] },
    {
      docked: makeDocked({ profile: { name: "quick-fix", gates: ["verify"], plan: false, review: "none", holds: { preLaunch: "never", land: "always", lowRisk: { maxFiles: 3, maxLines: 40 } } } }),
      statuses: ["verify"],
      mc: (argv) => (argv[0] === "submit" ? { exitCode: 5, stdout: "safe-mode: retry budget spent" } : { exitCode: 0, stdout: "ok" }),
      ask: () => ({ choice: "Abort" }),
    },
  );

  assert.equal(outcome.outcome, "safe-mode");
});

test("buildDockArgs and buildReviewRequest format exact runner arguments and review prompt", () => {
  assert.deepEqual(
    buildDockArgs({ missionId: "m-1", station: "site", briefPath: "/b.md", profile: "quick-fix", preLaunch: "never", land: "auto-if-low-risk", capcomThreadId: "t-cap" }, "run-9"),
    ["dock", "site", "m-1", "--brief", "/b.md", "--profile", "quick-fix", "--pre-launch", "never", "--land", "auto-if-low-risk", "--workflow", "run-9", "--capcom-thread", "t-cap"],
  );
  const req = buildReviewRequest({ missionControl: "/mc", missionId: "m-1", sha: "abc", dockPath: "/dock", baseSha: "def", allowedFiles: ["app/**"], evidencePath: "/records/m-1/evidence" });
  assert.match(req, /^Read \/mc\/modules\/roles\/reviewer\.md before anything else\./);
  assert.match(req, /SHA:\s+abc \(return this exact 40-character SHA/);
  assert.match(req, /Diff:\s+git -C \/dock diff def abc/);
  assert.match(req, /Fix evidence:\s+\/records\/m-1\/evidence/);
});

test("Request changes at Land Hold runs the closing gate on Crew even when status is awaiting-go, and links the PR", () => {
  const crewPrompts: string[] = [];
  const landAsks: Extract<WorkflowOp, { readonly op: "ask" }>[] = [];
  let landAskCount = 0;
  const docked = makeDocked({
    profile: { name: "quick-fix", gates: ["verify"], plan: false, review: "none", holds: { preLaunch: "never", land: "always", lowRisk: { maxFiles: 3, maxLines: 40 } } },
  });
  const { outcome, ops } = runProgram(
    { missionId: "m-1", station: "site", briefPath: "/brief.md", profile: "quick-fix", allowedFiles: ["app/a.ts"] },
    {
      docked,
      statuses: ["verify", "push", "push", "awaiting-go", "awaiting-go", "push", "push", "awaiting-go"],
      sendThread: (threadId, prompt) => {
        crewPrompts.push(prompt);
        return { threadId, output: { summary: "updated" }, text: "" };
      },
      ask: (op) => {
        landAsks.push(op);
        landAskCount += 1;
        return landAskCount === 1 ? { choice: "Request changes", reason: "rename the label" } : { choice: "Go" };
      },
    },
  );

  assert.equal(outcome.outcome, "landed");
  assert.equal(crewPrompts.length, 2);
  assert.match(crewPrompts[1] ?? "", /rename the label/);
  assert.equal(ops.filter((o) => o.op === "mc" && o.argv[0] === "submit").length, 2);
  assert.deepEqual(landAsks[0]?.links, [{ label: "PR #7", url: "https://github.com/owner/site/pull/7" }]);
});

test("Review round 2 disagreement offers only Request changes or Abort and reworks Crew even when status is hold", () => {
  const crewPrompts: string[] = [];
  let reviewCalls = 0;
  let reviewHoldOp: Extract<WorkflowOp, { readonly op: "ask" }> | undefined;
  const { outcome, ops } = runProgram(
    { missionId: "m-1", station: "site", briefPath: "/brief.md", profile: "bug-fix" },
    {
      docked: makeDocked({ profile: { holds: { preLaunch: "never", land: "always", lowRisk: { maxFiles: 3, maxLines: 40 } } } }),
      statuses: ["reproduce", "fix", "push", "push", "hold", "hold", "push", "push", "awaiting-go"],
      startThread: (role) => {
        if (role === "reviewer") {
          reviewCalls += 1;
          return {
            threadId: `t-rev-${reviewCalls}`,
            output: reviewCalls === 1
              ? { sha: "a".repeat(40), verdict: "request-changes", blocking: [{ summary: "edge case", file: "app/a.ts" }], nonBlocking: [] }
              : { sha: "a".repeat(40), verdict: "approve", blocking: [], nonBlocking: [] },
            text: "",
          };
        }
        return { threadId: "t-crew", output: { allowedFiles: ["app/**"], summary: "plan" }, text: "" };
      },
      sendThread: (threadId, prompt) => {
        crewPrompts.push(prompt);
        return prompt.includes("reproduction/predicate")
          ? { threadId, output: { check: "unit", file: "tests/a.test.ts", name: "repro", summary: "repro" }, text: "" }
          : { threadId, output: { summary: "fixed" }, text: "" };
      },
      mc: (argv) => (argv[0] === "review" && reviewCalls === 1 ? { exitCode: 4, stdout: "disagreement" } : { exitCode: 0, stdout: "ok" }),
      ask: (op) => {
        if (op.name.startsWith("review-hold")) {
          reviewHoldOp = op;
          return { choice: "Request changes", reason: "handle null too" };
        }
        return { choice: "Go" };
      },
    },
  );

  assert.equal(outcome.outcome, "landed");
  assert.ok(reviewHoldOp);
  assert.deepEqual(reviewHoldOp.choices, [{ value: "Request changes", requireReason: true }, "Abort"]);
  assert.ok(crewPrompts.some((p) => p.includes("handle null too")));
  assert.ok(ops.some((o) => o.op === "start-thread" && o.role === "reviewer" && o.prompt.includes("/records/m-1/evidence")));
});

test("land --go refusal re-prompts Land Hold instead of discarding the Dock and PR", () => {
  let landGoCalls = 0;
  const asks: string[] = [];
  const docked = makeDocked({
    profile: { name: "quick-fix", gates: ["verify"], plan: false, review: "none", holds: { preLaunch: "never", land: "always", lowRisk: { maxFiles: 3, maxLines: 40 } } },
  });
  const { outcome, ops } = runProgram(
    { missionId: "m-1", station: "site", briefPath: "/brief.md", profile: "quick-fix", allowedFiles: ["app/a.ts"] },
    {
      docked,
      statuses: ["verify", "push", "push", "awaiting-go"],
      mc: (argv) => {
        if (argv[0] === "land" && argv.includes("--go")) {
          landGoCalls += 1;
          return landGoCalls === 1 ? { exitCode: 1, stdout: "land refused:\n  - required status check is pending" } : { exitCode: 0, stdout: "landed" };
        }
        return { exitCode: 0, stdout: "ok" };
      },
      ask: (op) => {
        asks.push(`${op.name}: ${op.title}`);
        return { choice: "Go" };
      },
    },
  );

  assert.equal(outcome.outcome, "landed");
  assert.equal(landGoCalls, 2);
  assert.equal(asks.length, 2);
  assert.match(asks[1] ?? "", /required status check is pending/);
  assert.equal(ops.some((o) => o.op === "mc" && o.argv.join(" ") === "recover m-1 discard"), false);
});

test("transient push failure and malformed review errors escalate to retryable Holds instead of aborting", () => {
  let pushCalls = 0;
  let reviewCalls = 0;
  const asks: string[] = [];
  const { outcome } = runProgram(
    { missionId: "m-1", station: "site", briefPath: "/brief.md", profile: "bug-fix" },
    {
      docked: makeDocked({ profile: { holds: { preLaunch: "never", land: "always", lowRisk: { maxFiles: 3, maxLines: 40 } } } }),
      statuses: ["reproduce", "fix", "push", "push", "awaiting-go"],
      startThread: (role) => {
        if (role === "reviewer") {
          reviewCalls += 1;
          return {
            threadId: `t-rev-${reviewCalls}`,
            output: { sha: reviewCalls === 1 ? "short" : "a".repeat(40), verdict: "approve", blocking: [], nonBlocking: [] },
            text: "",
          };
        }
        return { threadId: "t-crew", output: { allowedFiles: ["app/**"], summary: "plan" }, text: "" };
      },
      sendThread: (threadId, prompt) =>
        prompt.includes("reproduction/predicate")
          ? { threadId, output: { check: "unit", file: "tests/a.test.ts", name: "repro", summary: "repro" }, text: "" }
          : { threadId, output: { summary: "fixed" }, text: "" },
      mc: (argv) => {
        if (argv[0] === "push") {
          pushCalls += 1;
          return pushCalls === 1 ? { exitCode: 1, stdout: "fatal: unable to access origin" } : { exitCode: 0, stdout: "pushed" };
        }
        if (argv[0] === "review") {
          return reviewCalls === 1 ? { exitCode: 1, stdout: 'error: the verdict\'s "sha" must be a full commit SHA' } : { exitCode: 0, stdout: "Review approve" };
        }
        return { exitCode: 0, stdout: "ok" };
      },
      ask: (op) => {
        asks.push(op.name);
        if (op.name.startsWith("push-hold")) return { choice: "Retry" };
        if (op.name.startsWith("review-error")) return { choice: "Retry Review" };
        return { choice: "Go" };
      },
    },
  );

  assert.equal(outcome.outcome, "landed");
  assert.deepEqual(asks, ["push-hold-1", "review-error-1", "land-hold-1"]);
});

test("workflow structured output schemas obey strict JSON Schema rules (every property required)", () => {
  const checkStrict = (schema: Record<string, unknown>, path: string): void => {
    if (schema.type === "object" && typeof schema.properties === "object" && schema.properties !== null) {
      assert.equal(schema.additionalProperties, false, `${path} must forbid additionalProperties`);
      const keys = Object.keys(schema.properties as Record<string, unknown>).sort();
      const req = [...((schema.required as readonly string[] | undefined) ?? [])].sort();
      assert.deepEqual(req, keys, `${path} must list every property in required`);
      for (const [k, v] of Object.entries(schema.properties as Record<string, Record<string, unknown>>)) {
        checkStrict(v, `${path}.${k}`);
      }
    }
    if (schema.type === "array" && typeof schema.items === "object" && schema.items !== null) {
      assert.equal("minItems" in schema, false, `${path} should avoid minItems for strict schema portability`);
      checkStrict(schema.items as Record<string, unknown>, `${path}[]`);
    }
    assert.equal("minimum" in schema, false, `${path} should avoid minimum for strict schema portability`);
  };
  checkStrict(PLAN_SCHEMA, "PLAN_SCHEMA");
  checkStrict(REPRODUCE_SCHEMA, "REPRODUCE_SCHEMA");
  checkStrict(COMMIT_SCHEMA, "COMMIT_SCHEMA");
  checkStrict(VERDICT_SCHEMA, "VERDICT_SCHEMA");
});
