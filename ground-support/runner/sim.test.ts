import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Station } from "./catalog.ts";
import { recordAttempt } from "./gate.ts";
import { gradeMission, readScenario, resetScenario } from "./sim.ts";
import { commit, makeStation, sh } from "./test-station.ts";

const ACCEPTANCE = `import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
test("acceptance", () => assert.equal(readFileSync("src/v.txt", "utf8"), "fixed"));
`;

function simSetUp(sim = true) {
  const { root, stationPath, origin } = makeStation({ "src/v.txt": "broken" });
  sh(stationPath, "tag", "scenario/v");
  const station: Station = { name: "sim", repository: "local/sim", path: stationPath, baseBranch: "main", env: [], testPaths: [], setup: [], checks: [], sim };
  const simKeys = join(root, "sim-keys");
  mkdirSync(join(simKeys, "v"), { recursive: true });
  writeFileSync(join(simKeys, "v", "key.json"), JSON.stringify({ tag: "scenario/v", acceptance: "test/acceptance.test.js" }));
  writeFileSync(join(simKeys, "v", "acceptance.test.js"), ACCEPTANCE);
  const recordsDir = join(root, "flight-records", "sim-1");
  const accept = (head: string) =>
    recordAttempt(recordsDir, { gate: "fix", missionId: "sim-1", scopeLockId: 1, head, verdict: "accepted", reasons: [], steps: [], charged: false, flakes: [] });
  const grade = () => gradeMission(station, readScenario(simKeys, "v"), "sim-1", recordsDir, join(root, "scratch"), join(root, "flight-records", "sims"));
  return { root, stationPath, origin, station, simKeys, accept, grade };
}

test("a scenario is read from its key, and an unknown or unsafe name is refused", () => {
  const s = simSetUp();
  assert.deepEqual(readScenario(s.simKeys, "v"), { name: "v", tag: "scenario/v", acceptance: "test/acceptance.test.js", dir: join(s.simKeys, "v") });
  assert.throws(() => readScenario(s.simKeys, "missing"), /no Sim scenario named missing/);
  assert.throws(() => readScenario(s.simKeys, "../v"), /no Sim scenario/);
});

test("reset points the Sim Station's base branch on origin at the scenario's commit", () => {
  const s = simSetUp();
  const tagged = sh(s.stationPath, "rev-parse", "scenario/v");
  commit(s.stationPath, "src/v.txt", "fixed");
  sh(s.stationPath, "push", "-q", "origin", "main");

  assert.equal(resetScenario(s.station, readScenario(s.simKeys, "v"), join(s.root, "docks")), tagged);

  assert.equal(sh(s.origin, "rev-parse", "main"), tagged);
  assert.equal(sh(s.stationPath, "rev-parse", "origin/main"), tagged);
});

test("reset refuses a Station that isn't a Sim, or one with a Dock", () => {
  const real = simSetUp(false);
  assert.throws(() => resetScenario(real.station, readScenario(real.simKeys, "v"), join(real.root, "docks")), /isn't a Sim Station/);

  const docked = simSetUp();
  mkdirSync(join(docked.root, "docks"));
  writeFileSync(join(docked.root, "docks", "sim.lock"), "m-1");
  assert.throws(() => resetScenario(docked.station, readScenario(docked.simKeys, "v"), join(docked.root, "docks")), /has a Dock/);
});

test("grading runs the hidden acceptance test on the last accepted Fix, and records the grade apart from mission records", async () => {
  const s = simSetUp();
  assert.equal((await s.grade()).outcome, "no-fix");

  const passing = simSetUp();
  const fixed = commit(passing.stationPath, "src/v.txt", "fixed");
  passing.accept(fixed);
  const grade = await passing.grade();
  assert.deepEqual([grade.outcome, grade.sha], ["passed", fixed]);
  assert.deepEqual(JSON.parse(readFileSync(join(passing.root, "flight-records", "sims", "sim-1.json"), "utf8")).outcome, "passed");
  assert.equal(existsSync(join(passing.stationPath, "test", "acceptance.test.js")), false);
  assert.equal(sh(passing.stationPath, "worktree", "list").split("\n").length, 1);

  const failing = simSetUp();
  failing.accept(commit(failing.stationPath, "src/v.txt", "weakened"));
  assert.equal((await failing.grade()).outcome, "failed");
});

test("grading refuses a Station that isn't a Sim", async () => {
  const real = simSetUp(false);
  await assert.rejects(real.grade(), /no answer key/);
});
