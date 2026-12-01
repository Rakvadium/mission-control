import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recordAttempt, verifiedAt } from "./gate.ts";
import { gateStation, NAME } from "./gate-fixture.ts";
import { commit, sh } from "./test-station.ts";

async function reproduced(seed: Record<string, string> = {}, test = `test: ${NAME}`) {
  const s = gateStation(seed);
  const lock = s.approve();
  const reproCommit = commit(s.dock.path, "tests/bug.test.txt", test);
  const attempt = await s.run(lock);
  assert.equal(attempt.verdict, "accepted", attempt.reasons.join("; "));
  return { ...s, lock, reproCommit };
}

test("a fix on top of the accepted Reproduce passes the gate and records Fix evidence for that commit", async () => {
  const s = await reproduced();
  const head = commit(s.dock.path, "src/fixed.txt", "fix");

  const attempt = await s.runFix(s.lock);

  assert.equal(attempt.verdict, "accepted", attempt.reasons.join("; "));
  assert.equal(attempt.record?.sha, head);
  assert.equal(attempt.record?.reproduceCommit, s.reproCommit);
  assert.equal(attempt.record?.testsChanged, false);
  assert.equal(JSON.parse(readFileSync(attempt.record?.evidencePath ?? "", "utf8")).verdict, "passed");
  assert.deepEqual(verifiedAt(s.recordsDir, "fix", s.lock.id, head), attempt.record);
  assert.equal(verifiedAt(s.recordsDir, "fix", s.lock.id, s.reproCommit), undefined);
});

test("without an accepted Reproduce under the current Scope Lock, Fix refuses", async () => {
  const s = gateStation();
  const lock = s.approve();
  commit(s.dock.path, "src/fixed.txt", "fix");

  const attempt = await s.runFix(lock);

  assert.equal(attempt.verdict, "refused");
  assert.match(attempt.reasons.join(), /no accepted Reproduce/);
});

test("a fix that doesn't descend from the accepted Reproduce commit is refused", async () => {
  const s = await reproduced();
  sh(s.dock.path, "reset", "-q", "--hard", s.lock.baseSha);
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}, rewritten history`);
  commit(s.dock.path, "src/fixed.txt", "fix");

  const attempt = await s.runFix(s.lock);

  assert.equal(attempt.verdict, "refused");
  assert.match(attempt.reasons.join(), /doesn't descend from the accepted Reproduce commit/);
});

test("a test weakened so it no longer catches the bug on the base code is refused", async () => {
  const s = await reproduced();
  commit(s.dock.path, "src/fixed.txt", "fix");
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME} ALWAYS-PASS`);

  const attempt = await s.runFix(s.lock);

  assert.equal(attempt.verdict, "refused");
  assert.match(attempt.reasons.join(), /must still run and fail on the base code/);
  assert.equal(attempt.record, undefined);
});

test("an edited test whose original version fails on the fixed code is a hold for the Flight Director", async () => {
  const s = await reproduced({}, `test: ${NAME} STRICT`);
  commit(s.dock.path, "src/fixed.txt", "loose fix");
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME} loosened`);

  const attempt = await s.runFix(s.lock);

  assert.equal(attempt.verdict, "hold");
  assert.match(attempt.reasons.join(), /original test must pass on the fixed code, but it was failed/);
  assert.equal(attempt.steps.some((step) => step.name === "full Verify at HEAD"), false);
});

test("a harmless edit to the test, like removing a comment, still passes and is recorded as a test change", async () => {
  const s = await reproduced({}, `test: ${NAME}\n// explain`);
  commit(s.dock.path, "src/fixed.txt", "fix");
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}`);

  const attempt = await s.runFix(s.lock);

  assert.equal(attempt.verdict, "accepted", attempt.reasons.join("; "));
  assert.equal(attempt.record?.testsChanged, true);
});

test("a fix that breaks another check fails the full Verify and is refused, with the evidence named", async () => {
  const s = await reproduced();
  commit(s.dock.path, "src/lint-broken.txt", "x");
  commit(s.dock.path, "src/fixed.txt", "fix");

  const attempt = await s.runFix(s.lock);

  assert.equal(attempt.verdict, "refused");
  assert.match(attempt.reasons.join(), /lint must pass, but it failed twice, and it passes on the base/);
  const named = /evidence: (.+\.json)/.exec(attempt.reasons.join("\n"))?.[1];
  assert.ok(named !== undefined && existsSync(named), attempt.reasons.join("; "));
});

test("a dirty Dock or a change outside the allowed files is refused before anything runs", async () => {
  const dirty = await reproduced();
  commit(dirty.dock.path, "src/fixed.txt", "fix");
  writeFileSync(join(dirty.dock.path, "src", "app.txt"), "uncommitted");
  const dirtyAttempt = await dirty.runFix(dirty.lock);
  assert.equal(dirtyAttempt.verdict, "refused");
  assert.match(dirtyAttempt.reasons.join(), /uncommitted changes/);
  assert.deepEqual(dirtyAttempt.steps, []);

  const scoped = gateStation();
  const lock = scoped.approve(["tests/**", "src/fixed.txt"]);
  commit(scoped.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  assert.equal((await scoped.run(lock)).verdict, "accepted");
  commit(scoped.dock.path, "src/fixed.txt", "fix");
  commit(scoped.dock.path, "src/extra.txt", "scope creep");
  const scopedAttempt = await scoped.runFix(lock);
  assert.equal(scopedAttempt.verdict, "refused");
  assert.match(scopedAttempt.reasons.join(), /outside the allowed files: src\/extra\.txt/);
  assert.deepEqual(scopedAttempt.steps, []);
});

test("in Safe Mode the Fix gate refuses before running anything, and the refusal isn't charged", async () => {
  const s = await reproduced();
  const head = commit(s.dock.path, "src/fixed.txt", "fix");
  const failed = { gate: "fix", missionId: "m-1", scopeLockId: s.lock.id, head, verdict: "refused", reasons: ["lint must pass"], steps: [], charged: true, flakes: [] } as const;
  recordAttempt(s.recordsDir, failed);
  recordAttempt(s.recordsDir, failed);

  const attempt = await s.runFix(s.lock);

  assert.equal(attempt.verdict, "safe-mode");
  assert.equal(attempt.charged, false);
  assert.deepEqual(attempt.steps, []);
  assert.match(attempt.reasons.join(), /same real failure happened twice in a row/);
});
