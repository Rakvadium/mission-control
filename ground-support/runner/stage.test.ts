import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Budget } from "./gate.ts";
import { gateDone, nextGate, verifiedAt } from "./gate.ts";
import { gateStation, NAME } from "./gate-fixture.ts";
import { commit, sh } from "./test-station.ts";

const PATHFINDER: Budget = { retryBudget: 3, gates: ["reproduce", "stage", "fix"] };

async function predicate(stages: number, test = `test: ${NAME}`) {
  const s = gateStation({}, { budget: PATHFINDER });
  const lock = s.approvePlan(stages);
  const predicateCommit = commit(s.dock.path, "tests/bug.test.txt", test);
  const attempt = await s.run(lock);
  assert.equal(attempt.verdict, "accepted", attempt.reasons.join("; "));
  return { ...s, lock, predicateCommit };
}

test("the predicate gate is the Reproduce gate: it refuses a product change and a predicate that already passes on the base", async () => {
  const product = gateStation({}, { budget: PATHFINDER });
  const productLock = product.approvePlan(2);
  commit(product.dock.path, "src/fixed.txt", "fix");
  const refused = await product.run(productLock);
  assert.equal(refused.verdict, "refused");
  assert.match(refused.reasons.join(), /changes files that aren't tests/);

  const passing = gateStation({ "src/fixed.txt": "already" }, { budget: PATHFINDER });
  const passingLock = passing.approvePlan(2);
  commit(passing.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  const passes = await passing.run(passingLock);
  assert.equal(passes.verdict, "refused");
  assert.match(passes.reasons.join(), /must run and fail on the base code, but it was passed/);
});

test("Stages are accepted while the predicate still fails, the plan routes each submission, and the Fix gate verifies only the last Stage", async () => {
  const s = await predicate(3);
  assert.equal(nextGate(s.recordsDir, s.lock, PATHFINDER.gates), "stage");

  const first = commit(s.dock.path, "src/step-1.txt", "harness");
  const one = await s.runStage(s.lock);
  assert.equal(one.verdict, "accepted", one.reasons.join("; "));
  assert.deepEqual(one.record, { sha: first, stage: 1, stages: 3 });
  assert.equal(one.steps.some((step) => step.name === `${NAME} (only)`), false);

  commit(s.dock.path, "src/early-fix.txt", "skips a Stage");
  const early = await s.runFix(s.lock);
  assert.equal(early.verdict, "refused");
  assert.match(early.reasons.join(), /Flight Plan of 3 Stages and has 1 accepted, so this is Stage 2, not the last/);

  const two = await s.runStage(s.lock);
  assert.equal(two.verdict, "accepted", two.reasons.join("; "));
  assert.equal(two.record?.stage, 2);
  assert.equal(gateDone(s.recordsDir, "stage", s.lock), true);
  assert.equal(nextGate(s.recordsDir, s.lock, PATHFINDER.gates), "fix");

  commit(s.dock.path, "src/step-3.txt", "one Stage too many");
  const extra = await s.runStage(s.lock);
  assert.equal(extra.verdict, "refused");
  assert.match(extra.reasons.join(), /Flight Plan of 3 Stages and has 2 accepted, so the next submission is the last Stage/);

  const head = commit(s.dock.path, "src/fixed.txt", "the predicate passes");
  const last = await s.runFix(s.lock);
  assert.equal(last.verdict, "accepted", last.reasons.join("; "));
  assert.equal(verifiedAt(s.recordsDir, "fix", s.lock.id, head)?.sha, head);
});

test("a Stage that adds no commit, edits the predicate, breaks a check or runs without a Flight Plan is refused", async () => {
  const s = await predicate(3);
  const empty = await s.runStage(s.lock);
  assert.equal(empty.verdict, "refused");
  assert.match(empty.reasons.join(), /Stage 1 must be a new commit on top of/);

  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME} ALWAYS-PASS`);
  const edited = await s.runStage(s.lock);
  assert.equal(edited.verdict, "refused");
  assert.match(edited.reasons.join(), /changes the predicate's test files \(tests\/bug\.test\.txt\)/);

  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  commit(s.dock.path, "src/lint-broken.txt", "x");
  const broken = await s.runStage(s.lock);
  assert.equal(broken.verdict, "refused");
  assert.equal(broken.charged, true);
  assert.match(broken.reasons.join(), /lint must pass, but it failed twice, and it passes on the base/);

  const bugFix = gateStation({}, { budget: PATHFINDER });
  const lock = bugFix.approve();
  commit(bugFix.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  assert.equal((await bugFix.run(lock)).verdict, "accepted");
  commit(bugFix.dock.path, "src/step-1.txt", "x");
  const unplanned = await bugFix.runStage(lock);
  assert.equal(unplanned.verdict, "refused");
  assert.match(unplanned.reasons.join(), /approved no Flight Plan/);
});

test("a pre-launch packet changed after approval is a hold at the Stage gate and at the Fix gate", async () => {
  const s = await predicate(2);
  writeFileSync(join(s.dock.path, ".mission", "pre-launch-packet.md"), "Flight Plan: one Stage fewer");
  commit(s.dock.path, "src/step-1.txt", "x");
  const stageHold = await s.runStage(s.lock);
  assert.deepEqual([stageHold.verdict, stageHold.charged], ["hold", false]);
  assert.match(stageHold.reasons.join(), /pre-launch packet changed since Scope Lock 1 approved its Flight Plan/);

  writeFileSync(join(s.dock.path, ".mission", "pre-launch-packet.md"), "Flight Plan: the Stages");
  assert.equal((await s.runStage(s.lock)).verdict, "accepted");
  commit(s.dock.path, "src/fixed.txt", "fix");
  writeFileSync(join(s.dock.path, ".mission", "pre-launch-packet.md"), "Flight Plan: rewritten");
  const fixHold = await s.runFix(s.lock);
  assert.equal(fixHold.verdict, "hold");
  assert.match(fixHold.reasons.join(), /pre-launch packet changed/);
});

test("the last Stage needs its own commit, and a predicate weakened in it is refused by the Fix gate", async () => {
  const s = await predicate(2);
  commit(s.dock.path, "src/fixed.txt", "Stage 1 already makes the predicate pass");
  assert.equal((await s.runStage(s.lock)).verdict, "accepted");
  const noOp = await s.runFix(s.lock);
  assert.equal(noOp.verdict, "refused");
  assert.match(noOp.reasons.join(), /the last Stage must be a new commit on top of the accepted Stage 1 commit/);

  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME} ALWAYS-PASS`);
  const weakened = await s.runFix(s.lock);
  assert.equal(weakened.verdict, "refused");
  assert.match(weakened.reasons.join(), /must still run and fail on the base code/);
});

test("an empty commit, or a commit and its revert, changes no tree, so it is neither a Stage nor the last Stage", async () => {
  const s = await predicate(2);
  const empty = () => sh(s.dock.path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "nothing");
  empty();
  const hollow = await s.runStage(s.lock);
  assert.equal(hollow.verdict, "refused");
  assert.match(hollow.reasons.join(), /Stage 1 must be a new commit on top of .* that changes its tree/);

  commit(s.dock.path, "src/step-1.txt", "tried");
  sh(s.dock.path, "-c", "user.name=t", "-c", "user.email=t@t", "revert", "--no-edit", "HEAD");
  const reverted = await s.runStage(s.lock);
  assert.equal(reverted.verdict, "refused");
  assert.match(reverted.reasons.join(), /that changes its tree/);

  commit(s.dock.path, "src/step-1.txt", "kept");
  assert.equal((await s.runStage(s.lock)).verdict, "accepted");
  empty();
  const last = await s.runFix(s.lock);
  assert.equal(last.verdict, "refused");
  assert.match(last.reasons.join(), /the last Stage must be a new commit on top of the accepted Stage 1 commit .* that changes its tree/);
});

test("a one-Stage Flight Plan goes from the predicate straight to the Fix gate", async () => {
  const s = await predicate(1);
  assert.equal(nextGate(s.recordsDir, s.lock, PATHFINDER.gates), "fix");
  commit(s.dock.path, "src/fixed.txt", "fix");
  assert.equal((await s.runFix(s.lock)).verdict, "accepted");
});
