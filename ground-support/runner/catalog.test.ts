import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readProfile, readStation } from "./catalog.ts";

const valid = {
  repository: "o/s",
  path: "/station",
  baseBranch: "main",
  testPaths: ["**/*.stories.tsx"],
  setup: [{ name: "install", argv: ["npm", "ci"], timeoutMs: 1 }],
  checks: [
    { name: "storybook-tests", argv: ["npm", "run", "test-storybook"], timeoutMs: 1, cases: ["node", "scripts/test-case.mjs", "storybook"] },
    { name: "lint", argv: ["npm", "run", "lint"], timeoutMs: 1 },
  ],
};

function catalog(entry: string): string {
  const dir = mkdtempSync(join(tmpdir(), "catalog-"));
  writeFileSync(join(dir, "s.md"), entry);
  return dir;
}

const block = (config: unknown): string => `# s\n\n\`\`\`json\n${JSON.stringify(config)}\n\`\`\`\n`;

test("the Catalog reads a Station's test paths and each check's optional cases command", () => {
  const station = readStation(catalog(block(valid)), "s");

  assert.deepEqual(station.testPaths, ["**/*.stories.tsx"]);
  assert.deepEqual(station.checks[0]?.cases, ["node", "scripts/test-case.mjs", "storybook"]);
  assert.equal(station.checks[1]?.cases, undefined);
  assert.equal(station.checks[1]?.outputCapBytes, 1024 * 1024);
  assert.equal(station.sim, false);
  assert.deepEqual(station.protectedPaths, []);
  assert.equal(readStation(catalog(block({ ...valid, sim: true })), "s").sim, true);
  assert.deepEqual(readStation(catalog(block({ ...valid, protectedPaths: ["package.json", "auth/**"] })), "s").protectedPaths, ["package.json", "auth/**"]);
});

test("an entry with no json block, or a missing or mistyped field, is rejected by name", () => {
  const broken: [string, string, RegExp][] = [
    ["no json block", "# s\n\nprose only\n", /no json block/],
    ["missing repository", block({ ...valid, repository: undefined }), /"repository"/],
    ["empty baseBranch", block({ ...valid, baseBranch: "" }), /"baseBranch"/],
    ["empty argv", block({ ...valid, checks: [{ name: "x", argv: [], timeoutMs: 1 }] }), /"argv"/],
    ["string timeout", block({ ...valid, checks: [{ name: "x", argv: ["a"], timeoutMs: "1" }] }), /"timeoutMs"/],
    ["non-string test path", block({ ...valid, testPaths: [3] }), /"testPaths"/],
    ["non-string protected path", block({ ...valid, protectedPaths: [""] }), /"protectedPaths"/],
    ["non-boolean sim", block({ ...valid, sim: "yes" }), /"sim"/],
    ["bad cases command", block({ ...valid, checks: [{ name: "x", argv: ["a"], timeoutMs: 1, cases: "node x" }] }), /"cases"/],
  ];
  for (const [label, entry, message] of broken) {
    assert.throws(() => readStation(catalog(entry), "s"), message, label);
  }
});

const GATES = ["reproduce", "fix"];

test("a Profile's retry budget must be a positive integer", () => {
  assert.equal(readProfile(catalog(block({ retryBudget: 3, gates: GATES })), "s").retryBudget, 3);
  for (const retryBudget of [0, 2.5, "3", undefined]) {
    assert.throws(() => readProfile(catalog(block({ retryBudget, gates: GATES })), "s"), /"retryBudget"/, String(retryBudget));
  }
});

test("a Profile selects known gate kinds in an order the runner can run, and carries its file's digest", () => {
  const dir = catalog(block({ retryBudget: 3, gates: GATES }));
  const profile = readProfile(dir, "s");
  assert.deepEqual(profile.gates, GATES);
  assert.equal(profile.digest, `sha256:${createHash("sha256").update(readFileSync(join(dir, "s.md"))).digest("hex")}`);
  const refused: [unknown, RegExp][] = [
    [undefined, /"gates" is missing/],
    ["reproduce", /"gates" is missing/],
    [[], /names no gate/],
    [["reproduce", "deploy"], /names "deploy", and the runner knows only reproduce, stage, fix, verify/],
    [["fix"], /runs the fix gate without the reproduce gate before it/],
    [["fix", "reproduce"], /runs the fix gate without the reproduce gate before it/],
    [["reproduce", "reproduce", "fix"], /runs the reproduce gate twice/],
    [["reproduce"], /ends with the reproduce gate, which doesn't verify HEAD/],
    [["reproduce", "stage"], /ends with the stage gate, which doesn't verify HEAD/],
    [["stage", "fix"], /runs the stage gate without the reproduce gate before it/],
  ];
  for (const [gates, message] of refused) {
    assert.throws(() => readProfile(catalog(block({ retryBudget: 3, gates })), "s"), message, JSON.stringify(gates));
  }
  assert.deepEqual(readProfile(catalog(block({ retryBudget: 3, gates: ["reproduce", "stage", "fix"] })), "s").gates, ["reproduce", "stage", "fix"]);
  const quick = readProfile(
    catalog(block({ retryBudget: 2, gates: ["verify"], plan: false, review: "none", holds: { preLaunch: "never", land: "auto-if-low-risk", lowRisk: { maxFiles: 2, maxLines: 20 } } })),
    "s",
  );
  assert.deepEqual([quick.gates, quick.plan, quick.review, quick.holds], [["verify"], false, "none", { preLaunch: "never", land: "auto-if-low-risk", lowRisk: { maxFiles: 2, maxLines: 20 } }]);
  assert.throws(() => readProfile(catalog(block({ retryBudget: 2, gates: ["verify"], review: "unknown" })), "s"), /"review"/);
  assert.throws(() => readProfile(catalog(block({ retryBudget: 2, gates: ["verify"], holds: { land: "maybe" } })), "s"), /"holds\.land"/);
  assert.throws(() => readProfile(dir, "missing"), /no Profile named missing/);
  assert.throws(() => readProfile(dir, "../s"), /no Profile named \.\.\/s/);
});
