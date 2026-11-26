import assert from "node:assert/strict";
import { test } from "node:test";
import { parseVerdict } from "./review.ts";

const SHA = "a".repeat(40);
const valid = { sha: SHA, verdict: "request-changes", blocking: [{ summary: "bug", file: "app/x.ts" }], nonBlocking: [{ summary: "style" }], extra: "dropped" };

test("a verdict keeps only its SHA, verdict and findings", () => {
  assert.deepEqual(parseVerdict(JSON.stringify(valid)), {
    sha: SHA,
    verdict: "request-changes",
    blocking: [{ summary: "bug", file: "app/x.ts" }],
    nonBlocking: [{ summary: "style" }],
  });
});

test("a verdict that isn't JSON, or has a bad SHA, verdict or finding, is refused by field", () => {
  const broken: [string, RegExp][] = [
    ["not json", /isn't JSON/],
    ["null", /"sha"/],
    [JSON.stringify({ ...valid, sha: "abc" }), /"sha"/],
    [JSON.stringify({ ...valid, verdict: "approved" }), /"verdict"/],
    [JSON.stringify({ ...valid, blocking: "none" }), /"blocking"/],
    [JSON.stringify({ ...valid, blocking: [{ file: "x" }] }), /"blocking"/],
    [JSON.stringify({ ...valid, nonBlocking: [{ summary: "s", file: 3 }] }), /"nonBlocking"/],
    [JSON.stringify({ ...valid, verdict: "approve" }), /approves with blocking findings/],
  ];
  for (const [text, message] of broken) {
    assert.throws(() => parseVerdict(text), message, text);
  }
});
