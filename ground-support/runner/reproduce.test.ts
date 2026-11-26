import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Station } from "./catalog.ts";
import { createDock } from "./dock.ts";
import { checkEnvironment } from "./environment.ts";
import { acceptedReproduce, gateAttempts, reproduce, type ReproduceRequest } from "./reproduce.ts";
import { approveScope } from "./scope-lock.ts";
import { commit, makeStation, sh } from "./test-station.ts";

const NAME = "keeps focus";
const WRAPPER = `
const fs = require("fs");
const [mode, file, name] = process.argv.slice(2);
if (fs.existsSync("INFRA.test.txt")) process.exit(12);
if (!fs.existsSync(file) || !fs.readFileSync(file, "utf8").includes(name)) process.exit(11);
if (mode === "except") process.exit(fs.existsSync("src/other-broken.txt") ? 10 : 0);
if (fs.readFileSync(file, "utf8").includes("ALWAYS-PASS")) process.exit(0);
process.exit(fs.existsSync("src/fixed.txt") ? 0 : 10);
`;

function setUp(seed: Record<string, string> = {}) {
  const { root, stationPath } = makeStation({ "src/app.txt": "app", ...seed });
  const tools = join(root, "tools");
  mkdirSync(tools);
  writeFileSync(join(tools, "wrapper.cjs"), WRAPPER);
  const station: Station = {
    name: "site",
    repository: "o/site",
    path: stationPath,
    baseBranch: "main",
    env: [],
    testPaths: ["**/*.test.txt"],
    setup: [],
    checks: [
      { name: "tests", argv: [process.execPath, "-e", ""], timeoutMs: 20_000, outputCapBytes: 4096, cases: [process.execPath, join(tools, "wrapper.cjs")] },
      { name: "lint", argv: [process.execPath, "-e", "process.exit(require('fs').existsSync('src/lint-broken.txt') ? 1 : 0)"], timeoutMs: 20_000, outputCapBytes: 4096 },
    ],
  };
  const docksRoot = join(root, "docks");
  const dock = createDock({ missionId: "m-1", station: "site", stationPath, baseBranch: "main", docksRoot });
  const recordsDir = join(root, "flight-records", "m-1");
  const approve = (allowedFiles: string[] = ["**"]) =>
    approveScope(recordsDir, { briefDigest: "sha256:b", baseSha: sh(dock.path, "merge-base", "HEAD", "origin/main"), allowedFiles });
  const run = (lock: ReturnType<typeof approve>, target = { check: "tests", file: "tests/bug.test.txt", name: NAME }) => {
    const request: ReproduceRequest = {
      missionId: "m-1",
      lock,
      recordsDir,
      station,
      dockPath: dock.path,
      target,
      env: checkEnvironment(process.env, []),
      scratchRoot: join(root, "scratch"),
    };
    return reproduce(request);
  };
  return { dock, recordsDir, stationPath, approve, run };
}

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

test("other failures in the owning check, or in any other check, are refused", async () => {
  const inSuite = setUp({ "src/other-broken.txt": "x" });
  const lockA = inSuite.approve();
  commit(inSuite.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  assert.match((await inSuite.run(lockA)).reasons.join(), /rest of tests must pass, but it was failed/);

  const elsewhere = setUp({ "src/lint-broken.txt": "x" });
  const lockB = elsewhere.approve();
  commit(elsewhere.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  assert.match((await elsewhere.run(lockB)).reasons.join(), /lint must pass, but it failed/);
});

test("a setup error is recorded as infrastructure, not as a refusal or an acceptance", async () => {
  const s = setUp();
  const lock = s.approve();
  mkdirSync(join(s.dock.path, "tests"), { recursive: true });
  writeFileSync(join(s.dock.path, "tests", "bug.test.txt"), `test: ${NAME}`);
  writeFileSync(join(s.dock.path, "INFRA.test.txt"), "x");
  sh(s.dock.path, "add", "-A");
  sh(s.dock.path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "repro");

  const attempt = await s.run(lock);

  assert.equal(attempt.verdict, "infrastructure");
  assert.equal(acceptedReproduce(s.recordsDir, lock.id), undefined);
});

test("an accepted Reproduce can't be replaced under the same Scope Lock", async () => {
  const s = setUp();
  const lock = s.approve();
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  assert.equal((await s.run(lock)).verdict, "accepted");

  const again = await s.run(lock);

  assert.equal(again.verdict, "refused");
  assert.match(again.reasons.join(), /already has an accepted Reproduce/);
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

test("a dirty Dock or a change outside the allowed files is refused before anything runs", async () => {
  const dirty = setUp();
  const lockA = dirty.approve();
  commit(dirty.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  writeFileSync(join(dirty.dock.path, "src", "app.txt"), "uncommitted");
  assert.match((await dirty.run(lockA)).reasons.join(), /uncommitted changes/);

  const scoped = setUp();
  const lockB = scoped.approve(["src/**"]);
  commit(scoped.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  const attempt = await scoped.run(lockB);
  assert.match(attempt.reasons.join(), /outside the allowed files: tests\/bug\.test\.txt/);
  assert.deepEqual(attempt.steps, []);
});

test("every attempt is recorded, whatever its verdict", async () => {
  const s = setUp();
  const lock = s.approve();
  commit(s.dock.path, "tests/bug.test.txt", `test: ${NAME} ALWAYS-PASS`);
  await s.run(lock);
  await s.run(lock);
  assert.deepEqual(gateAttempts(s.recordsDir).map((attempt) => attempt.verdict), ["refused", "refused"]);
});
