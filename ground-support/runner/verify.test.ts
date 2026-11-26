import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkEnvironment } from "./environment.ts";
import { commit, makeStation, sh } from "./test-station.ts";
import { type Step, verify, type VerifyRequest } from "./verify.ts";

const node = process.execPath;

function step(name: string, script: string): Step {
  return { name, argv: [node, "-e", script], timeoutMs: 20_000, outputCapBytes: 16 * 1024 };
}

const pass = (name: string): Step => step(name, "");
const fail = (name: string): Step => step(name, "process.exit(1)");

function setUp(): { request: (overrides?: Partial<VerifyRequest>) => VerifyRequest; stationPath: string; sha: string } {
  const { root, stationPath } = makeStation({ ".gitignore": "dist/\n", "app.txt": "ok" });
  const sha = sh(stationPath, "rev-parse", "HEAD");
  return {
    stationPath,
    sha,
    request: (overrides = {}) => ({
      missionId: "m-1",
      scopeLockId: 1,
      briefDigest: "sha256:brief",
      stationPath,
      sha,
      baseSha: sha,
      setup: [],
      checks: [pass("lint")],
      env: checkEnvironment(process.env, []),
      scratchRoot: join(root, "scratch"),
      evidenceRoot: join(root, "evidence"),
      ...overrides,
    }),
  };
}

test("passing checks produce passed evidence on disk, tied to the SHA, mission and Brief", async () => {
  const s = setUp();
  const { evidence, evidencePath } = await verify(s.request({ checks: [pass("lint"), pass("test")] }));

  assert.equal(evidence.verdict, "passed");
  const stored = JSON.parse(readFileSync(evidencePath, "utf8"));
  assert.deepEqual(
    [stored.missionId, stored.briefDigest, stored.sha, stored.verdict],
    ["m-1", "sha256:brief", s.sha, "passed"],
  );
  assert.deepEqual(
    stored.steps.map((entry: { result: { name: string; outcome: string } }) => [entry.result.name, entry.result.outcome]),
    [["lint", "passed"], ["test", "passed"]],
  );
});

test("a failing check fails the run, and the remaining checks still run", async () => {
  const s = setUp();
  const { evidence } = await verify(s.request({ checks: [fail("lint"), pass("test")] }));
  assert.equal(evidence.verdict, "failed");
  assert.deepEqual(evidence.steps.map((entry) => entry.result.outcome), ["failed", "passed"]);
});

test("a check that edits a tracked file fails the run and stops it, naming the file", async () => {
  const s = setUp();
  const { evidence } = await verify(
    s.request({ checks: [step("sneaky", "require('fs').writeFileSync('app.txt', 'changed')"), pass("test")] }),
  );
  assert.equal(evidence.verdict, "failed");
  assert.equal(evidence.steps.length, 1);
  assert.deepEqual(evidence.steps[0]?.checkoutChanged?.paths, ["app.txt"]);
});

test("a check that moves HEAD fails the run, even if it leaves no changed files", async () => {
  const s = setUp();
  const moveHead = "require('child_process').execFileSync('git', ['-c','user.name=t','-c','user.email=t@t','commit','-q','--allow-empty','-m','x'])";
  const { evidence } = await verify(s.request({ checks: [step("committer", moveHead)] }));
  assert.equal(evidence.verdict, "failed");
  assert.notEqual(evidence.steps[0]?.checkoutChanged?.head, s.sha);
});

test("a new untracked file fails the run, but gitignored build output does not", async () => {
  const s = setUp();
  const build = await verify(
    s.request({ checks: [step("build", "const fs=require('fs');fs.mkdirSync('dist');fs.writeFileSync('dist/out.js','x')")] }),
  );
  assert.equal(build.evidence.verdict, "passed");

  const stray = await verify(s.request({ checks: [step("stray", "require('fs').writeFileSync('new.txt','x')")] }));
  assert.equal(stray.evidence.verdict, "failed");
  assert.deepEqual(stray.evidence.steps[0]?.checkoutChanged?.paths, ["new.txt"]);
});

test("a failed setup step fails the run without running any checks", async () => {
  const s = setUp();
  const { evidence } = await verify(s.request({ setup: [fail("install")], checks: [pass("lint")] }));
  assert.equal(evidence.verdict, "failed");
  assert.deepEqual(evidence.steps.map((entry) => entry.phase), ["setup"]);
});

test("checks run against the requested SHA, not a later commit on the branch", async () => {
  const s = setUp();
  commit(s.stationPath, "broken.txt");
  const { evidence } = await verify(
    s.request({ checks: [step("no-broken", "require('fs').existsSync('broken.txt') && process.exit(1)")] }),
  );
  assert.equal(evidence.verdict, "passed");
});

test("a checkout holding paths past Windows' 260-character limit is still cleaned up", async () => {
  const s = setUp();
  const deep = "const p=require('path').join('dist',...Array(8).fill('n'.repeat(40)));require('fs').mkdirSync(p,{recursive:true});require('fs').writeFileSync(require('path').join(p,'f.txt'),'x')";
  const outcome = await verify(s.request({ checks: [step("deep", deep)] }));

  assert.equal(outcome.evidence.verdict, "passed");
  assert.equal(outcome.cleanupError, undefined);
  assert.equal(readdirSync(s.request().scratchRoot).length, 0);
  assert.equal(sh(s.stationPath, "worktree", "list").split("\n").length, 1);
});

test("every run writes its own record, and the throwaway checkout is removed", async () => {
  const s = setUp();
  const first = await verify(s.request({ checks: [fail("lint")] }));
  const second = await verify(s.request());

  assert.notEqual(first.evidencePath, second.evidencePath);
  assert.equal(JSON.parse(readFileSync(first.evidencePath, "utf8")).verdict, "failed");
  assert.equal(readdirSync(join(first.evidencePath, "..")).length, 2);
  assert.equal(readdirSync(s.request().scratchRoot).length, 0);
  assert.equal(sh(s.stationPath, "worktree", "list").split("\n").length, 1);
});
