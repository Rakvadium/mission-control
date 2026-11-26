import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkEnvironment } from "./environment.ts";
import { decideLand, gatherLandFacts, ghForge, land, type LandFacts } from "./land.ts";
import { commit, makeStation, sh } from "./test-station.ts";
import type { Evidence } from "./verify.ts";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);

function evidence(overrides: Partial<Evidence> = {}): Evidence {
  return {
    missionId: "m-1",
    briefDigest: "sha256:brief",
    sha: HEAD,
    baseSha: BASE,
    startedAt: "2026-11-26T00:00:00.000Z",
    finishedAt: "2026-11-26T00:01:00.000Z",
    verdict: "passed",
    steps: [],
    ...overrides,
  };
}

function facts(overrides: Partial<LandFacts> = {}): LandFacts {
  return {
    missionId: "m-1",
    briefDigest: "sha256:brief",
    headSha: HEAD,
    baseSha: BASE,
    mergeBase: BASE,
    evidence: [{ path: "/evidence/run.json", record: evidence() }],
    review: { sha: HEAD, blocking: [], nonBlocking: [{ summary: "style" }] },
    changedPaths: ["app/page.tsx", "app/page.test.ts"],
    allowedFiles: ["app/**"],
    flightDirectorGo: true,
    ...overrides,
  };
}

function refusal(input: LandFacts): readonly string[] {
  const decision = decideLand(input);
  assert.equal(decision.go, false);
  return decision.go ? [] : decision.reasons;
}

test("everything in order is a Go, pointing at the evidence it relied on", () => {
  assert.deepEqual(decideLand(facts()), { go: true, evidencePath: "/evidence/run.json" });
});

test("no Go from the Flight Director means no Land", () => {
  assert.match(refusal(facts({ flightDirectorGo: false })).join(), /Go/);
});

test("evidence only counts when it passed, for this exact SHA, mission and Brief", () => {
  for (const record of [
    evidence({ verdict: "failed" }),
    evidence({ sha: "c".repeat(40) }),
    evidence({ missionId: "m-2" }),
    evidence({ briefDigest: "sha256:other" }),
  ]) {
    assert.match(refusal(facts({ evidence: [{ path: "/e.json", record }] })).join(), /no passing evidence/);
  }
});

test("a branch that is behind the base is refused, because the merged result was never tested", () => {
  assert.match(refusal(facts({ mergeBase: "d".repeat(40) })).join(), /behind the base/);
});

test("the review must exist, cover this SHA and have no blocking findings", () => {
  assert.match(refusal(facts({ review: undefined })).join(), /no Independent Review/);
  assert.match(refusal(facts({ review: { sha: BASE, blocking: [], nonBlocking: [] } })).join(), /covers/);
  assert.match(
    refusal(facts({ review: { sha: HEAD, blocking: [{ summary: "bug" }], nonBlocking: [] } })).join(),
    /blocking/,
  );
});

test("a change outside the allowed files is refused and named", () => {
  const reasons = refusal(facts({ changedPaths: ["app/page.tsx", "package.json"], allowedFiles: ["app/**"] }));
  assert.match(reasons.join(), /package\.json/);
  assert.doesNotMatch(reasons.join(), /page\.tsx/);
});

test("every reason is reported at once", () => {
  assert.equal(refusal(facts({ flightDirectorGo: false, review: undefined, changedPaths: ["x"] })).length, 3);
});

test("gathering facts reads the branch's changes and position against the remote base", () => {
  const { root, stationPath, origin } = makeStation();
  sh(stationPath, "checkout", "-q", "-b", "mission/m-1");
  commit(stationPath, "app/new.ts");
  const head = sh(stationPath, "rev-parse", "HEAD");
  const input = {
    stationPath,
    baseBranch: "main",
    headSha: head,
    missionId: "m-1",
    briefDigest: "sha256:brief",
    evidenceRoot: join(root, "evidence"),
    review: undefined,
    allowedFiles: ["app/**"],
    flightDirectorGo: true,
  };

  const current = gatherLandFacts(input);
  assert.deepEqual(current.changedPaths, ["app/new.ts"]);
  assert.equal(current.mergeBase, current.baseSha);

  const pusher = join(root, "pusher");
  sh(root, "clone", "-q", origin, pusher);
  commit(pusher, "other.txt");
  sh(pusher, "push", "-q", "origin", "main");
  const behind = gatherLandFacts(input);
  assert.notEqual(behind.mergeBase, behind.baseSha);
  assert.deepEqual(behind.changedPaths, ["app/new.ts"]);
});

function fakeGh(dir: string): { env: Record<string, string>; calls: () => string[][] } {
  const log = join(dir, "gh-calls.jsonl");
  const script = join(dir, "fake-gh.cjs");
  writeFileSync(
    script,
    `const fs=require("fs");const a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+"\\n");` +
      `if(process.env.FAKE_GH_FAIL&&a[1]==="merge"){process.stderr.write("head commit changed");process.exit(1)}` +
      `if(a[1]==="view")process.stdout.write("${"e".repeat(40)}\\n");`,
  );
  if (process.platform === "win32") {
    writeFileSync(join(dir, "gh.cmd"), `@"${process.execPath}" "${script}" %*\r\n`);
  } else {
    writeFileSync(join(dir, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(join(dir, "gh"), 0o755);
  }
  const env = checkEnvironment(process.env, ["FAKE_GH_FAIL"]);
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  env[pathKey] = `${dir}${process.platform === "win32" ? ";" : ":"}${env[pathKey] ?? ""}`;
  return {
    env,
    calls: () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as string[]),
  };
}

test("landing squash-merges with the head commit pinned and records the merged SHA", async () => {
  const { root } = makeStation();
  const bin = join(root, "bin");
  mkdirSync(bin);
  const gh = fakeGh(bin);

  const result = await land(facts(), 42, ghForge("owner/site", root, gh.env));

  assert.deepEqual(result, { landed: true, mergedSha: "e".repeat(40), evidencePath: "/evidence/run.json" });
  const merge = gh.calls()[0] ?? [];
  assert.deepEqual(merge.slice(0, 3), ["pr", "merge", "42"]);
  assert.ok(merge.includes("--squash"));
  assert.equal(merge[merge.indexOf("--match-head-commit") + 1], HEAD);
});

test("a refused decision never calls GitHub, and a refused merge is reported, not thrown", async () => {
  const { root } = makeStation();
  const bin = join(root, "bin");
  mkdirSync(bin);
  const gh = fakeGh(bin);

  const refused = await land(facts({ flightDirectorGo: false }), 42, ghForge("owner/site", root, gh.env));
  assert.equal(refused.landed, false);
  assert.throws(() => gh.calls());

  const failing = await land(facts(), 42, ghForge("owner/site", root, { ...gh.env, FAKE_GH_FAIL: "1" }));
  assert.ok(!failing.landed);
  assert.match(failing.reasons.join(), /head commit changed/);
});
