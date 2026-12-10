import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recordAttempt } from "./gate.ts";
import { writeLandRecord } from "./land.ts";
import { recordReview } from "./review.ts";
import { UNPINNED_PROFILE } from "./catalog.ts";
import { approveScope } from "./scope-lock.ts";
import { missionStatus, type StatusInput } from "./status.ts";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);

function records() {
  const dir = mkdtempSync(join(tmpdir(), "status-"));
  const input = (over: Partial<StatusInput> = {}): StatusInput => ({ missionId: "m-1", station: "site", recordsDir: dir, head: HEAD, docked: true, packetReady: true, pullRequest: undefined, profile: UNPINNED_PROFILE, reviewLimit: 2, ...over });
  const lock = () => approveScope(dir, { briefDigest: "sha256:b", baseSha: BASE, allowedFiles: ["**"] });
  const attempt = (gate: "reproduce" | "fix", verdict: "accepted" | "refused" | "hold" | "infrastructure" | "safe-mode", reasons: string[] = [], head = HEAD) =>
    recordAttempt(dir, gate === "reproduce"
      ? { gate, missionId: "m-1", scopeLockId: 1, head, verdict, reasons, steps: [], charged: verdict === "refused", flakes: [], ...(verdict === "accepted" ? { record: { check: "t", file: "f", name: "n", kind: "commit" as const, commit: head, baseSha: BASE, testPaths: [] } } : {}) }
      : { gate, missionId: "m-1", scopeLockId: 1, head, verdict, reasons, steps: [], charged: verdict === "refused", flakes: [], ...(verdict === "accepted" ? { record: { sha: head, reproduceCommit: BASE, testsChanged: false, evidencePath: "/e.json" } } : {}) });
  const review = (verdict: "approve" | "request-changes", summary = "bug") =>
    recordReview(dir, { sha: HEAD, verdict, blocking: verdict === "approve" ? [] : [{ summary }], nonBlocking: [], missionId: "m-1", scopeLockId: 1, briefDigest: "sha256:b", threadId: "t", crewProvider: "a", reviewerProvider: "b" });
  return { dir, input, lock, attempt, review };
}

test("a mission walks from planning and approval to Land, one stage at a time, with pips that fill in order", () => {
  const r = records();
  const stage = (over?: Partial<StatusInput>) => missionStatus(r.input(over));
  assert.deepEqual([stage({ packetReady: false }).stage, stage({ packetReady: false }).needsYou], ["planning", false]);
  assert.deepEqual([stage().stage, stage().needsYou], ["awaiting-approval", true]);

  r.lock();
  assert.equal(stage().stage, "reproduce");
  assert.equal(stage().pips.reproduce, "current");

  r.attempt("reproduce", "accepted");
  assert.deepEqual([stage().stage, stage().pips.reproduce, stage().pips.fix], ["fix", "passed", "current"]);

  r.attempt("fix", "accepted");
  assert.equal(stage().stage, "push");
  assert.deepEqual([stage({ pullRequest: 5 }).stage, stage({ pullRequest: 5 }).pips.review], ["review", "current"]);

  r.review("approve");
  const waiting = stage({ pullRequest: 5 });
  assert.deepEqual([waiting.stage, waiting.needsYou, waiting.pips.go], ["awaiting-go", true, "hold"]);

  writeLandRecord(r.dir, { pullRequest: 5, headSha: HEAD, mergedSha: "e".repeat(40), evidencePath: "/e.json", mergedBy: "runner" });
  const landed = stage({ pullRequest: 5 });
  assert.equal(landed.stage, "landed");
  assert.deepEqual(Object.values(landed.pips), ["passed", "passed", "passed", "passed"]);

  mkdirSync(join(r.dir, "mission"));
  assert.equal(stage({ pullRequest: 5, docked: false, head: undefined }).stage, "recovered");
  assert.equal(stage({ pullRequest: 5, docked: false, head: undefined }).head, HEAD);
});

test("a refusal marks its pip, and a hold or Safe Mode stops the mission for you", () => {
  const r = records();
  r.lock();
  r.attempt("reproduce", "refused", ["the test passed on the base"]);
  const refused = missionStatus(r.input());
  assert.deepEqual([refused.stage, refused.pips.reproduce, refused.detail, refused.budget.charged], ["reproduce", "refused", "last Reproduce refused", 1]);

  r.attempt("reproduce", "accepted");
  r.attempt("fix", "hold", ["lint also fails on the base"]);
  const held = missionStatus(r.input());
  assert.deepEqual([held.stage, held.needsYou, held.pips.fix, held.detail], ["hold", true, "hold", "lint also fails on the base"]);

  r.attempt("fix", "safe-mode", ["the mission has used its retry budget"]);
  const safe = missionStatus(r.input());
  assert.deepEqual([safe.stage, safe.needsYou], ["safe-mode", true]);
  assert.equal(safe.budget.attempts, 2);
});

test("review changes send the mission back to Fix, and the round limit makes it a hold", () => {
  const r = records();
  r.lock();
  r.attempt("reproduce", "accepted");
  r.attempt("fix", "accepted");
  r.review("request-changes", "™ becomes tm");
  const back = missionStatus(r.input({ pullRequest: 5 }));
  assert.deepEqual([back.stage, back.pips.fix, back.pips.review], ["fix", "passed", "refused"]);
  assert.match(back.detail, /™ becomes tm/);

  r.review("request-changes");
  const held = missionStatus(r.input({ pullRequest: 5 }));
  assert.deepEqual([held.stage, held.needsYou, held.pips.review, held.budget.reviewRounds], ["hold", true, "hold", 2]);
});

test("a one-Stage plan's Stage pip, which needs no acceptance, passes only once Reproduce has", () => {
  const r = records();
  const profile = { ...UNPINNED_PROFILE, name: "pathfinder", gates: ["reproduce", "stage", "fix"] as const };
  approveScope(r.dir, { briefDigest: "sha256:b", baseSha: BASE, allowedFiles: ["**"], flightPlan: { stages: 1, packetDigest: "sha256:p" } });
  const approved = missionStatus(r.input({ profile }));
  assert.deepEqual([approved.stage, approved.pips.reproduce, approved.pips.stage], ["reproduce", "current", "pending"]);
  r.attempt("reproduce", "refused", ["the test passed on the base"]);
  assert.deepEqual([missionStatus(r.input({ profile })).pips.reproduce, missionStatus(r.input({ profile })).pips.stage], ["refused", "pending"]);
  r.attempt("reproduce", "accepted");
  const fixing = missionStatus(r.input({ profile }));
  assert.deepEqual([fixing.stage, fixing.pips.reproduce, fixing.pips.stage, fixing.pips.fix], ["fix", "passed", "passed", "current"]);
});

test("a quick-fix Profile with verify gate and no review skips the Review stage and pip", () => {
  const r = records();
  const profile = { ...UNPINNED_PROFILE, name: "quick-fix", retryBudget: 2, gates: ["verify"] as const, plan: false, review: "none" as const };
  r.lock();
  const waiting = missionStatus(r.input({ profile }));
  assert.deepEqual([waiting.stage, Object.keys(waiting.pips)], ["verify", ["verify", "go"]]);
  recordAttempt(r.dir, { gate: "verify", missionId: "m-1", scopeLockId: 1, head: HEAD, verdict: "accepted", reasons: [], steps: [], charged: false, flakes: [], record: { sha: HEAD, evidencePath: "/e.json" } });
  assert.equal(missionStatus(r.input({ profile })).stage, "push");
  const ready = missionStatus(r.input({ profile, pullRequest: 5 }));
  assert.deepEqual([ready.stage, ready.needsYou, ready.pips], ["awaiting-go", true, { verify: "passed", go: "hold" }]);
});

test("the Kit manifest is reported when Dock recorded one", () => {
  const r = records();
  assert.equal(missionStatus(r.input()).kit, undefined);
  writeFileSync(join(r.dir, "kit.json"), JSON.stringify({ harness: "claude-code", flightRules: ["no-secrets"] }));
  assert.deepEqual(missionStatus(r.input()).kit?.flightRules, ["no-secrets"]);
});

test("archived mission-report marks a mission recovered even if the Dock folder lingered, and Sim copy skips PR wording", () => {
  const r = records();
  r.lock();
  r.attempt("reproduce", "accepted");
  r.attempt("fix", "accepted");
  const simAfterFix = missionStatus(r.input({ sim: true }));
  assert.equal(simAfterFix.stage, "push");
  assert.match(simAfterFix.detail, /recovering Sim/);
  assert.doesNotMatch(simAfterFix.detail, /opens the PR/);

  mkdirSync(join(r.dir, "mission"), { recursive: true });
  writeFileSync(join(r.dir, "mission", "mission-report.md"), "# Mission Report\n");
  const archived = missionStatus(r.input({ docked: true, sim: true }));
  assert.equal(archived.stage, "recovered");
});
