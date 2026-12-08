import assert from "node:assert/strict";
import { test } from "node:test";
import { type BlastRadiusFacts, decideHold, DEFAULT_LOW_RISK, parseHoldPolicy, parseNumstat } from "./policy.ts";

function facts(over: Partial<BlastRadiusFacts> = {}): BlastRadiusFacts {
  return {
    changedPaths: ["README.md"],
    changedLines: 4,
    hasBinary: false,
    protectedPaths: ["package.json", "auth/**"],
    limits: DEFAULT_LOW_RISK,
    cleanChecks: true,
    cleanReview: true,
    ...over,
  };
}

test("always holds and never auto-proceeds regardless of blast radius", () => {
  const held = decideHold("always", facts());
  assert.equal(held.hold, true);
  const auto = decideHold("never", facts({ changedPaths: ["package.json"], changedLines: 999, cleanChecks: false, cleanReview: false }));
  assert.equal(auto.hold, false);
});

test("auto-if-low-risk auto-proceeds only when every mechanical threshold holds", () => {
  assert.deepEqual(decideHold("auto-if-low-risk", facts()), { hold: false, reason: "within low-risk blast radius" });

  const cases: [string, Partial<BlastRadiusFacts>, RegExp][] = [
    ["too many files", { changedPaths: ["a.ts", "b.ts", "c.ts", "d.ts"] }, /changed 4 files \(limit 3\)/],
    ["too many lines", { changedLines: 41 }, /changed 41 lines \(limit 40\)/],
    ["binary change", { hasBinary: true }, /binary file/],
    ["protected path", { changedPaths: ["auth/login.ts"] }, /touched protected path\(s\): auth\/login\.ts/],
    ["dirty checks", { cleanChecks: false }, /checks did not pass cleanly/],
    ["dirty review", { cleanReview: false }, /review did not approve cleanly/],
  ];
  for (const [label, over, pattern] of cases) {
    const decision = decideHold("auto-if-low-risk", facts(over));
    assert.equal(decision.hold, true, label);
    assert.match(decision.reasons.join("; "), pattern, label);
  }
});

test("parseNumstat counts added and deleted lines and flags binary diffs", () => {
  assert.deepEqual(parseNumstat("3\t1\tsrc/a.ts\x000\t2\tREADME.md\x00"), {
    changedPaths: ["src/a.ts", "README.md"],
    changedLines: 6,
    hasBinary: false,
  });
  assert.deepEqual(parseNumstat("-\t-\tassets/logo.png\x002\t0\tdocs/page.md\x00"), {
    changedPaths: ["assets/logo.png", "docs/page.md"],
    changedLines: 2,
    hasBinary: true,
  });
});

test("parseHoldPolicy validates hold policy strings", () => {
  assert.equal(parseHoldPolicy("auto-if-low-risk", "--land"), "auto-if-low-risk");
  assert.throws(() => parseHoldPolicy("maybe", "--land"), /--land must be one of/);
});
