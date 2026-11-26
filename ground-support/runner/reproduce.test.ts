import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { CatalogCheck, Station } from "./catalog.ts";
import { createDock } from "./dock.ts";
import { checkEnvironment } from "./environment.ts";
import { acceptedReproduce, gateAttempts, reproduce, type ReproduceRequest } from "./reproduce.ts";
import { approveScope } from "./scope-lock.ts";
import type { Step } from "./verify.ts";
import { commit, makeStation, sh } from "./test-station.ts";

const NAME = "keeps focus";
const WRAPPER = `
const fs = require("fs");
const [mode, file, name] = process.argv.slice(2);
if (fs.existsSync("INFRA.test.txt")) process.exit(12);
if (fs.existsSync("needs-setup.txt") && !fs.existsSync("node_modules/ready")) process.exit(12);
if (!fs.existsSync(file) || !fs.readFileSync(file, "utf8").includes(name)) process.exit(11);
if (mode === "except") process.exit(fs.existsSync("src/other-broken.txt") || fs.existsSync("tests/stale.test.txt") ? 10 : 0);
if (fs.readFileSync(file, "utf8").includes("ALWAYS-PASS")) process.exit(0);
process.exit(fs.existsSync("src/fixed.txt") ? 0 : 10);
`;

const node = (script: string, timeoutMs = 20_000): Pick<Step, "argv" | "timeoutMs" | "outputCapBytes"> => ({
  argv: [process.execPath, "-e", script],
  timeoutMs,
  outputCapBytes: 4096,
});

function setUp(seed: Record<string, string> = {}, extra: { setup?: Step[]; checks?: CatalogCheck[] } = {}) {
  const { root, stationPath, origin } = makeStation({ ".gitignore": "node_modules/\n", "src/app.txt": "app", ...seed });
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
    setup: extra.setup ?? [],
    checks: [
      { name: "tests", ...node(""), cases: [process.execPath, join(tools, "wrapper.cjs")] },
      { name: "lint", ...node("process.exit(require('fs').existsSync('src/lint-broken.txt') ? 1 : 0)") },
      ...(extra.checks ?? []),
    ],
  };
  const docksRoot = join(root, "docks");
  const dock = createDock({ missionId: "m-1", station: "site", stationPath, baseBranch: "main", docksRoot });
  const recordsDir = join(root, "flight-records", "m-1");
  const approve = (allowedFiles: string[] = ["**"], baseSha = sh(dock.path, "merge-base", "HEAD", "origin/main")) =>
    approveScope(recordsDir, { briefDigest: "sha256:b", baseSha, allowedFiles });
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
  return { root, origin, dock, recordsDir, stationPath, approve, run };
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
  const suiteAttempt = await inSuite.run(lockA);
  assert.equal(suiteAttempt.verdict, "refused");
  assert.match(suiteAttempt.reasons.join(), /rest of tests must pass, but it was failed/);

  const elsewhere = setUp({ "src/lint-broken.txt": "x" });
  const lockB = elsewhere.approve();
  commit(elsewhere.dock.path, "tests/bug.test.txt", `test: ${NAME}`);
  const lintAttempt = await elsewhere.run(lockB);
  assert.equal(lintAttempt.verdict, "refused");
  assert.match(lintAttempt.reasons.join(), /lint must pass, but it failed/);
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
