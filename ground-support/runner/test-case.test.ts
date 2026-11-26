import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { CatalogCheck } from "./catalog.ts";
import { checkEnvironment } from "./environment.ts";
import { readStation } from "./catalog.ts";
import { runCase } from "./test-case.ts";

function wrapper(script: string): { check: CatalogCheck; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "test-case-"));
  const file = join(dir, "wrapper.cjs");
  writeFileSync(file, script);
  return {
    dir,
    check: { name: "storybook-tests", argv: ["unused"], timeoutMs: 10_000, outputCapBytes: 4096, cases: [process.execPath, file, "storybook"] },
  };
}

const request = (check: CatalogCheck, cwd: string) => ({
  check,
  mode: "only" as const,
  file: "a.stories.tsx",
  name: "Keeps focus",
  cwd,
  env: checkEnvironment(process.env, []),
});

test("each documented exit code maps to its outcome", async () => {
  for (const [code, outcome] of [[0, "passed"], [10, "failed"], [11, "no-match"], [12, "setup-error"]] as const) {
    const w = wrapper(`process.exit(${code})`);
    assert.equal((await runCase(request(w.check, w.dir))).outcome, outcome, `exit ${code}`);
  }
});

test("an undocumented exit code, a crash or a timeout is a setup error, never a test failure", async () => {
  const unknown = wrapper("process.exit(2)");
  assert.equal((await runCase(request(unknown.check, unknown.dir))).outcome, "setup-error");

  const crash = wrapper("throw new Error('boom')");
  assert.equal((await runCase(request(crash.check, crash.dir))).outcome, "setup-error");

  const hang = wrapper("setInterval(() => {}, 1000)");
  const slow = { ...hang.check, timeoutMs: 300 };
  assert.equal((await runCase(request(slow, hang.dir))).outcome, "setup-error");
});

test("the wrapper receives the mode, file and exact name as separate arguments", async () => {
  const w = wrapper(`require("fs").writeFileSync(require("path").join(process.cwd(), "args.json"), JSON.stringify(process.argv.slice(2)))`);
  await runCase({ ...request(w.check, w.dir), mode: "except", name: 'name with "quotes" & spaces' });
  assert.deepEqual(JSON.parse(readFileSync(join(w.dir, "args.json"), "utf8")), ["storybook", "except", "a.stories.tsx", 'name with "quotes" & spaces']);
});

test("a check without a cases command can't run a single test", async () => {
  const w = wrapper("process.exit(0)");
  const { cases: _cases, ...plain } = w.check;
  await assert.rejects(runCase(request(plain, w.dir)), /declares no cases command/);
});

test("the Catalog reads a check's cases command", () => {
  const dir = mkdtempSync(join(tmpdir(), "catalog-"));
  mkdirSync(join(dir, "stations"));
  const config = {
    repository: "o/s",
    path: dir,
    baseBranch: "main",
    checks: [
      { name: "storybook-tests", argv: ["npm", "run", "test-storybook"], timeoutMs: 1, cases: ["node", "scripts/test-case.mjs", "storybook"] },
      { name: "lint", argv: ["npm", "run", "lint"], timeoutMs: 1 },
    ],
  };
  writeFileSync(join(dir, "stations", "s.md"), `\`\`\`json\n${JSON.stringify(config)}\n\`\`\`\n`);

  const station = readStation(join(dir, "stations"), "s");

  assert.deepEqual(station.checks[0]?.cases, ["node", "scripts/test-case.mjs", "storybook"]);
  assert.equal(station.checks[1]?.cases, undefined);
});
