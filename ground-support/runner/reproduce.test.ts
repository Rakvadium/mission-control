import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { acceptedReproduce, gateAttempts } from "./gate.ts";
import { gateStation as setUp, NAME, node } from "./gate-fixture.ts";
import { commit, sh } from "./test-station.ts";

test("a test-only commit on the base whose named test fails there is accepted as Reproduce", async () => {
  const s = setUp();
  const lock = s.approve();
  const head = commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}`);

  const attempt = await s.run(lock);

  assert.equal(attempt.verdict, "accepted", attempt.reasons.join("; "));
  assert.deepEqual(attempt.record, {
    check: "tests",
    file: "tests/bug.test.txt",
    name: NAME,
    kind: "commit",
    commit: head,
    baseSha: lock.baseSha,
    testPaths: ["tests/bug.test.txt"],
  });
  assert.deepEqual(acceptedReproduce(s.recordsDir, lock.id), attempt.record);
  assert.equal(sh(s.stationPath, "worktree", "list").split("\n").length, 2);
});

test("a Reproduce commit that touches product code is refused", async () => {
  const s = setUp();
  const lock = s.approve();
  writeFileSync(join(s.dock.path, "src", "app.txt"), "changed");
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  sh(s.dock.path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--amend", "-a", "--no-edit");

  const attempt = await s.run(lock);

  assert.equal(attempt.verdict, "refused");
  assert.match(attempt.reasons.join(), /aren't tests: src\/app\.txt/);
});

test("the first Reproduce must sit directly on the Scope Lock base", async () => {
  const s = setUp();
  const lock = s.approve();
  commit(s.dock.path, "tests/helper.test.txt", "helper");
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}`);

  const attempt = await s.run(lock);

  assert.equal(attempt.verdict, "refused");
  assert.match(attempt.reasons.join(), /parent is .* not the Scope Lock base/);
});

test("a test that already passes on the base code doesn't reproduce anything", async () => {
  const s = setUp();
  const lock = s.approve();
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME} ALWAYS-PASS`);

  const attempt = await s.run(lock);

  assert.equal(attempt.verdict, "refused");
  assert.match(attempt.reasons.join(), /must run and fail on the base code, but it was passed/);
});

test("a name that doesn't match exactly one test is refused, not counted as a failure", async () => {
  const s = setUp();
  const lock = s.approve();
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}`);

  const attempt = await s.run(lock, { check: "tests", file: "tests/bug.test.txt", name: "no such test" });

  assert.equal(attempt.verdict, "refused");
  assert.match(attempt.reasons.join(), /but it was no-match/);
});

test("other failures in the owning check, or a test file that breaks another check, are refused and charged", async () => {
  const inSuite = setUp({ "src/other-broken.txt": "x" });
  const lockA = inSuite.approve();
  commit(inSuite.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  const suiteAttempt = await inSuite.run(lockA);
  assert.equal(suiteAttempt.verdict, "refused");
  assert.equal(suiteAttempt.charged, true);
  assert.match(suiteAttempt.reasons.join(), /rest of tests must pass, but it was failed/);

  const elsewhere = setUp();
  const lockB = elsewhere.approve();
  mkdirSync(join(elsewhere.dock.path, "tests"));
  writeFileSync(join(elsewhere.dock.path, "tests", "lint-broken.test.txt"), "x");
  sh(elsewhere.dock.path, "add", "tests/lint-broken.test.txt");
  commit(elsewhere.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  const lintAttempt = await elsewhere.run(lockB);
  assert.equal(lintAttempt.verdict, "refused");
  assert.equal(lintAttempt.charged, true);
  assert.match(lintAttempt.reasons.join(), /lint must pass, but it failed twice, and it passes on the base/);
});

test("a check that also fails on the base is a base failure, held for the Flight Director and not charged", async () => {
  const s = setUp({ "src/lint-broken.txt": "x" });
  const lock = s.approve();
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}`);

  const attempt = await s.run(lock);

  assert.equal(attempt.verdict, "hold");
  assert.equal(attempt.charged, false);
  assert.match(attempt.reasons.join(), /lint also fails on the base/);
});

test("a setup error, or another check timing out, is infrastructure, not a refusal or an acceptance", async () => {
  const s = setUp();
  const lock = s.approve();
  mkdirSync(join(s.dock.path, "tests"), { recursive: true });
  writeFileSync(join(s.dock.path, "tests", "bug.test.txt"), `test: ${NAME}`);
  writeFileSync(join(s.dock.path, "INFRA.test.txt"), "x");
  sh(s.dock.path, "add", "-A");
  sh(s.dock.path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "repro");
  assert.equal((await s.run(lock)).verdict, "infrastructure");
  assert.equal(acceptedReproduce(s.recordsDir, lock.id), undefined);

  const slow = setUp({}, { checks: [{ name: "build", ...node("setInterval(() => {}, 1000)", 300) }] });
  const slowLock = slow.approve();
  commit(slow.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  const attempt = await slow.run(slowLock);
  assert.equal(attempt.verdict, "infrastructure");
  assert.match(attempt.reasons.join(), /build timed-out/);
});

test("setup steps run in the checkout before the tests", async () => {
  const ready = "require('fs').mkdirSync('node_modules', { recursive: true }); require('fs').writeFileSync('node_modules/ready', 'x')";
  const s = setUp({ "needs-setup.txt": "x" }, { setup: [{ name: "install", ...node(ready) }] });
  const lock = s.approve();
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}`);

  const attempt = await s.run(lock);

  assert.equal(attempt.verdict, "accepted", attempt.reasons.join("; "));
  assert.deepEqual(attempt.steps.map((step) => step.name).slice(0, 2), ["install", `${NAME} (only)`]);
});

test("a check that changes the checkout is refused and stops the run", async () => {
  const s = setUp({}, { checks: [{ name: "format", ...node("require('fs').writeFileSync('src/app.txt', 'reformatted')") }] });
  const lock = s.approve();
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}`);

  const attempt = await s.run(lock);

  assert.equal(attempt.verdict, "refused");
  assert.match(attempt.reasons.join(), /format changed the checkout: src\/app\.txt/);
  assert.equal(attempt.steps.at(-1)?.name, "format");
});

test("a test file HEAD deletes is gone from the tree the gate judges", async () => {
  const s = setUp({ "tests/stale.test.txt": "stale" });
  const lock = s.approve();
  sh(s.dock.path, "rm", "-q", "tests/stale.test.txt");
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}`);

  const attempt = await s.run(lock);

  assert.equal(attempt.verdict, "accepted", attempt.reasons.join("; "));
  assert.deepEqual([...(attempt.record?.testPaths ?? [])].sort(), ["tests/bug.test.txt", "tests/stale.test.txt"]);
});

test("after re-approval, Reproduce is judged on the base with HEAD's tests overlaid, so fix commits can stay", async () => {
  const s = setUp();
  s.approve();
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  const head = commit(s.dock.path, "src/fixed.txt", "fix");
  const relock = s.approve();

  const attempt = await s.run(relock);

  assert.equal(attempt.verdict, "accepted", attempt.reasons.join("; "));
  assert.equal(attempt.record?.kind, "overlay");
  assert.equal(attempt.record?.commit, head);
});

test("after re-approval, HEAD must descend from the re-pinned base", async () => {
  const s = setUp();
  s.approve();
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  const pusher = join(s.root, "pusher");
  sh(s.root, "clone", "-q", s.origin, pusher);
  const newer = commit(pusher, "src/elsewhere.txt", "elsewhere");
  sh(pusher, "push", "-q", "origin", "main");
  sh(s.stationPath, "fetch", "-q", "origin");
  const relock = s.approve(["**"], newer);

  const attempt = await s.run(relock);

  assert.equal(attempt.verdict, "refused");
  assert.match(attempt.reasons.join(), /doesn't descend from the Scope Lock base/);
});

test("a dirty Dock or a change outside the allowed files is refused before anything runs", async () => {
  const dirty = setUp();
  const lockA = dirty.approve();
  commit(dirty.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  writeFileSync(join(dirty.dock.path, "src", "app.txt"), "uncommitted");
  const dirtyAttempt = await dirty.run(lockA);
  assert.equal(dirtyAttempt.verdict, "refused");
  assert.match(dirtyAttempt.reasons.join(), /uncommitted changes/);
  assert.deepEqual(dirtyAttempt.steps, []);

  const scoped = setUp();
  const lockB = scoped.approve(["src/**"]);
  commit(scoped.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  const scopedAttempt = await scoped.run(lockB);
  assert.equal(scopedAttempt.verdict, "refused");
  assert.match(scopedAttempt.reasons.join(), /outside the allowed files: tests\/bug\.test\.txt/);
  assert.deepEqual(scopedAttempt.steps, []);
});

test("every attempt is recorded, whatever its verdict", async () => {
  const s = setUp();
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  await s.run(s.approve(["src/**"]));
  await s.run(s.approve());
  assert.deepEqual(gateAttempts(s.recordsDir).map((attempt) => attempt.verdict), ["refused", "accepted"]);
});

test("a check that fails once and passes on its rerun is a flake: accepted, recorded and not charged", async () => {
  const counter = join(mkdtempSync(join(tmpdir(), "flaky-")), "runs");
  const script = `const fs = require("fs"); const p = ${JSON.stringify(counter)}; const n = fs.existsSync(p) ? Number(fs.readFileSync(p, "utf8")) + 1 : 1; fs.writeFileSync(p, String(n)); process.exit(n === 1 ? 1 : 0);`;
  const s = setUp({}, { checks: [{ name: "flaky", ...node(script) }] });
  const lock = s.approve();
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}`);

  const attempt = await s.run(lock);

  assert.equal(attempt.verdict, "accepted", attempt.reasons.join("; "));
  assert.deepEqual(attempt.flakes, ["flaky"]);
  assert.equal(attempt.charged, false);
});
