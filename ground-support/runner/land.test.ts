import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decideLand, gatherLandFacts, land, type LandFacts } from "./land.ts";
import { commit, makeStation, sh } from "./test-station.ts";
import type { StoredReview } from "./review.ts";
import type { Evidence } from "./verify.ts";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);

function evidence(overrides: Partial<Evidence> = {}): Evidence {
  return {
    missionId: "m-1",
    scopeLockId: 1,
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

function review(overrides: Partial<StoredReview> = {}): StoredReview {
  return {
    sha: HEAD,
    verdict: "approve",
    blocking: [],
    nonBlocking: [{ summary: "style" }],
    missionId: "m-1",
    scopeLockId: 1,
    briefDigest: "sha256:brief",
    threadId: "thread-1",
    crewProvider: "anthropic",
    reviewerProvider: "openai",
    at: "2026-11-26T00:02:00.000Z",
    ...overrides,
  };
}

function facts(overrides: Partial<LandFacts> = {}): LandFacts {
  return {
    missionId: "m-1",
    scopeLockId: 1,
    briefDigest: "sha256:brief",
    headSha: HEAD,
    baseSha: BASE,
    mergeBase: BASE,
    evidence: { path: "/evidence/run.json", record: evidence() },
    reviews: [review()],
    changedPaths: ["app/page.tsx", "app/page.test.ts"],
    allowedFiles: ["app/**"],
    flightDirectorGo: true,
    finalGate: "fix",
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

test("only an accepted Fix's evidence counts, and only when it passed for this exact SHA, mission, Brief and current Scope Lock", () => {
  assert.match(refusal(facts({ evidence: undefined })).join(), /no accepted Fix/);
  for (const record of [
    evidence({ verdict: "failed" }),
    evidence({ sha: "c".repeat(40) }),
    evidence({ missionId: "m-2" }),
    evidence({ briefDigest: "sha256:other" }),
    evidence({ scopeLockId: 0 }),
  ]) {
    assert.match(refusal(facts({ evidence: { path: "/e.json", record } })).join(), /no accepted Fix with passing evidence/);
  }
});

test("a branch that is behind the base is refused, because the merged result was never tested", () => {
  assert.match(refusal(facts({ mergeBase: "d".repeat(40) })).join(), /behind the base/);
});

test("only a stored review for this SHA, mission, Brief and current Scope Lock counts, and the latest must approve", () => {
  assert.match(refusal(facts({ reviews: [] })).join(), /no stored Independent Review/);
  for (const stale of [review({ sha: BASE }), review({ missionId: "m-2" }), review({ scopeLockId: 0 }), review({ briefDigest: "sha256:other" })]) {
    assert.match(refusal(facts({ reviews: [stale] })).join(), /no stored Independent Review/);
  }
  const changes = review({ verdict: "request-changes", blocking: [{ summary: "bug" }] });
  assert.match(refusal(facts({ reviews: [review(), changes] })).join(), /requests changes, with 1 blocking/);
  assert.match(refusal(facts({ reviews: [review({ verdict: "request-changes" })] })).join(), /requests changes/);
  assert.equal(decideLand(facts({ reviews: [changes, review()] })).go, true);
  assert.equal(decideLand(facts({ reviews: [], reviewRequired: false })).go, true);
});

test("a change outside the allowed files is refused and named", () => {
  const reasons = refusal(facts({ changedPaths: ["app/page.tsx", "package.json"], allowedFiles: ["app/**"] }));
  assert.match(reasons.join(), /package\.json/);
  assert.doesNotMatch(reasons.join(), /page\.tsx/);
});

test("every reason is reported at once", () => {
  assert.equal(refusal(facts({ flightDirectorGo: false, reviews: [], changedPaths: ["x"] })).length, 3);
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
    scopeLockId: 1,
    briefDigest: "sha256:brief",
    fix: undefined,
    reviews: [],
    allowedFiles: ["app/**"],
    flightDirectorGo: true,
    finalGate: "fix" as const,
  };

  const current = gatherLandFacts(input);
  assert.deepEqual(current.changedPaths, ["app/new.ts"]);
  assert.equal(current.mergeBase, current.baseSha);
  assert.equal(current.evidence, undefined);
  const evidencePath = join(root, "fix-evidence.json");
  writeFileSync(evidencePath, JSON.stringify(evidence({ sha: head })));
  const withFix = gatherLandFacts({ ...input, fix: { sha: head, reproduceCommit: BASE, testsChanged: false, evidencePath } });
  assert.deepEqual(withFix.evidence, { path: evidencePath, record: evidence({ sha: head }) });

  const pusher = join(root, "pusher");
  sh(root, "clone", "-q", origin, pusher);
  commit(pusher, "other.txt");
  sh(pusher, "push", "-q", "origin", "main");
  const behind = gatherLandFacts(input);
  assert.notEqual(behind.mergeBase, behind.baseSha);
  assert.deepEqual(behind.changedPaths, ["app/new.ts"]);
});

test("landing returns the merged SHA from the forge and the evidence it relied on", async () => {
  const merges: Array<[number, string]> = [];
  const forge = { merge: async (pullRequest: number, headSha: string) => (merges.push([pullRequest, headSha]), "e".repeat(40)) };

  const result = await land(facts(), 42, forge);

  assert.deepEqual(result, { landed: true, mergedSha: "e".repeat(40), evidencePath: "/evidence/run.json" });
  assert.deepEqual(merges, [[42, HEAD]]);
});

test("a refused decision never reaches the forge, and a refused merge is reported, not thrown", async () => {
  let called = false;
  const refused = await land(facts({ flightDirectorGo: false }), 42, {
    merge: async () => ((called = true), ""),
  });
  assert.equal(refused.landed, false);
  assert.equal(called, false);

  const failing = await land(facts(), 42, {
    merge: async () => {
      throw new Error("head commit changed");
    },
  });
  assert.ok(!failing.landed);
  assert.match(failing.reasons.join(), /head commit changed/);
});
