import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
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
  assert.equal(readStation(catalog(block({ ...valid, sim: true })), "s").sim, true);
});

test("an entry with no json block, or a missing or mistyped field, is rejected by name", () => {
  const broken: [string, string, RegExp][] = [
    ["no json block", "# s\n\nprose only\n", /no json block/],
    ["missing repository", block({ ...valid, repository: undefined }), /"repository"/],
    ["empty baseBranch", block({ ...valid, baseBranch: "" }), /"baseBranch"/],
    ["empty argv", block({ ...valid, checks: [{ name: "x", argv: [], timeoutMs: 1 }] }), /"argv"/],
    ["string timeout", block({ ...valid, checks: [{ name: "x", argv: ["a"], timeoutMs: "1" }] }), /"timeoutMs"/],
    ["non-string test path", block({ ...valid, testPaths: [3] }), /"testPaths"/],
    ["non-boolean sim", block({ ...valid, sim: "yes" }), /"sim"/],
    ["bad cases command", block({ ...valid, checks: [{ name: "x", argv: ["a"], timeoutMs: 1, cases: "node x" }] }), /"cases"/],
  ];
  for (const [label, entry, message] of broken) {
    assert.throws(() => readStation(catalog(entry), "s"), message, label);
  }
});

test("a Profile's retry budget must be a positive integer", () => {
  assert.equal(readProfile(catalog(block({ retryBudget: 3 })), "s").retryBudget, 3);
  for (const retryBudget of [0, 2.5, "3", undefined]) {
    assert.throws(() => readProfile(catalog(block({ retryBudget })), "s"), /"retryBudget"/, String(retryBudget));
  }
});
