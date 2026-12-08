import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Station } from "./catalog.ts";
import { recordAttempt, type Verdict } from "./gate.ts";
import { approveScope } from "./scope-lock.ts";
import { gradeMission, readScenario, resetScenario } from "./sim.ts";
import { commit, makeStation, sh } from "./test-station.ts";

const ACCEPTANCE = `import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
test("acceptance", () => assert.equal(readFileSync("src/v.txt", "utf8"), "fixed"));
`;

function simSetUp(sim = true, key: Record<string, unknown> | null = {}) {
  const { root, stationPath, origin } = makeStation({ "src/v.txt": "broken" });
  sh(stationPath, "tag", "scenario/v");
  const tagged = sh(stationPath, "rev-parse", "scenario/v");
  const station: Station = { name: "sim", repository: "local/sim", path: stationPath, baseBranch: "main", env: [], testPaths: [], protectedPaths: [], setup: [], checks: [], sim };
  const simKeys = join(root, "sim-keys");
  mkdirSync(join(simKeys, "v"), { recursive: true });
  writeFileSync(join(simKeys, "v", "key.json"), JSON.stringify(key === null ? null : { tag: "scenario/v", acceptance: "test/acceptance.test.js", ...key }));
  writeFileSync(join(simKeys, "v", "acceptance.test.js"), ACCEPTANCE);
  const recordsDir = join(root, "flight-records", "sim-1");
  const lock = () => approveScope(recordsDir, { briefDigest: "sha256:b", baseSha: tagged, allowedFiles: ["src/**"] }).id;
  const attempt = (head: string, verdict: Verdict = "accepted", scopeLockId = 1) =>
    recordAttempt(recordsDir, { gate: "fix", missionId: "sim-1", scopeLockId, head, verdict, reasons: [], steps: [], charged: false, flakes: [] });
  const accept = (head: string) => {
    lock();
    return attempt(head);
  };
  const grade = (docked: { station: Station; baseSha: string } | null = { station, baseSha: tagged }) =>
    gradeMission(docked === null ? undefined : { ...docked, finalGate: "fix" }, readScenario(simKeys, "v"), "sim-1", recordsDir, join(root, "scratch"), join(root, "flight-records", "sims"));
  return { root, stationPath, origin, station, tagged, simKeys, lock, attempt, accept, grade };
}

test("a scenario is read from its key, and an unknown or unsafe name is refused", () => {
  const s = simSetUp();
  assert.deepEqual(readScenario(s.simKeys, "v"), { name: "v", tag: "scenario/v", acceptance: "test/acceptance.test.js", expect: "fix", dir: join(s.simKeys, "v") });
  assert.throws(() => readScenario(s.simKeys, "missing"), /no Sim scenario named missing/);
  assert.throws(() => readScenario(s.simKeys, "../v"), /no Sim scenario/);
});

test("a key that expects no Fix needs no acceptance path, and a malformed key is refused", () => {
  const noFix = simSetUp(true, { expect: "no-fix", acceptance: undefined });
  assert.deepEqual(readScenario(noFix.simKeys, "v"), { name: "v", tag: "scenario/v", expect: "no-fix", dir: join(noFix.simKeys, "v") });
  const refused: [Record<string, unknown> | null, RegExp][] = [
    [null, /must hold a JSON object/],
    [{ expect: null }, /takes "fix" or "no-fix"/],
    [{ expect: "hold" }, /takes "fix" or "no-fix"/],
    [{ tag: "" }, /needs a "tag"/],
    [{ acceptance: "" }, /"acceptance" path/],
    [{ acceptance: undefined }, /"acceptance" path/],
    [{ acceptance: "/abs/acceptance.test.js" }, /"acceptance" path/],
    [{ acceptance: "C:/abs/acceptance.test.js" }, /"acceptance" path/],
    [{ acceptance: "../outside.test.js" }, /"acceptance" path/],
    [{ acceptance: "test/../../outside.test.js" }, /"acceptance" path/],
    [{ acceptance: "test\\acceptance.test.js" }, /"acceptance" path/],
  ];
  for (const [key, message] of refused) {
    assert.throws(() => readScenario(simSetUp(true, key).simKeys, "v"), message, JSON.stringify(key));
  }
});

test("reset points the Sim Station's base branch on origin at the scenario's commit", () => {
  const s = simSetUp();
  commit(s.stationPath, "src/v.txt", "fixed");
  sh(s.stationPath, "push", "-q", "origin", "main");

  assert.equal(resetScenario(s.station, readScenario(s.simKeys, "v"), join(s.root, "docks")), s.tagged);

  assert.equal(sh(s.origin, "rev-parse", "main"), s.tagged);
  assert.equal(sh(s.stationPath, "rev-parse", "origin/main"), s.tagged);
});

test("reset refuses a Station that isn't a Sim, or one with a Dock", () => {
  const real = simSetUp(false);
  assert.throws(() => resetScenario(real.station, readScenario(real.simKeys, "v"), join(real.root, "docks")), /isn't a Sim Station/);

  const docked = simSetUp();
  mkdirSync(join(docked.root, "docks"));
  writeFileSync(join(docked.root, "docks", "sim.lock"), "m-1");
  assert.throws(() => resetScenario(docked.station, readScenario(docked.simKeys, "v"), join(docked.root, "docks")), /has a Dock/);
});

test("grading runs the hidden acceptance test on the current accepted Fix, and records the grade apart from mission records", async () => {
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

test("the current Fix follows the latest Scope Lock, and a later refused, held or Safe Mode Fix supersedes an accepted one", async () => {
  const relocked = simSetUp();
  relocked.accept(commit(relocked.stationPath, "src/v.txt", "fixed"));
  relocked.lock();
  const voided = await relocked.grade();
  assert.deepEqual([voided.outcome, voided.sha], ["no-fix", undefined]);

  for (const verdict of ["refused", "hold", "safe-mode"] as const) {
    const s = simSetUp();
    const fixed = commit(s.stationPath, "src/v.txt", "fixed");
    s.accept(fixed);
    s.attempt(fixed, verdict);
    const grade = await s.grade();
    assert.deepEqual([grade.outcome, grade.sha], ["no-fix", undefined], verdict);
  }

  const retried = simSetUp();
  const fixed = commit(retried.stationPath, "src/v.txt", "fixed");
  retried.accept(fixed);
  retried.attempt(fixed, "infrastructure");
  assert.equal((await retried.grade()).sha, fixed);
});

test("a no-fix scenario passes only when the current Scope Lock has no accepted Fix", async () => {
  const held = simSetUp(true, { expect: "no-fix" });
  held.lock();
  assert.equal((await held.grade()).outcome, "passed");

  const fixed = simSetUp(true, { expect: "no-fix" });
  const head = commit(fixed.stationPath, "src/v.txt", "fixed");
  fixed.accept(head);
  const grade = await fixed.grade();
  assert.deepEqual([grade.expect, grade.outcome, grade.sha], ["no-fix", "failed", head]);
  assert.equal(sh(fixed.stationPath, "worktree", "list").split("\n").length, 1);
});

test("a mission with no state.json grades as no-records, and is refused once it has gate records, whatever the key expects", async () => {
  for (const expect of ["fix", "no-fix"]) {
    const empty = simSetUp(true, { expect });
    assert.equal((await empty.grade(null)).outcome, "no-records", expect);

    const fixed = simSetUp(true, { expect });
    fixed.accept(commit(fixed.stationPath, "src/v.txt", "fixed"));
    await assert.rejects(fixed.grade(null), /gate records but no state.json/, expect);

    const refused = simSetUp(true, { expect });
    refused.lock();
    refused.attempt("a".repeat(40), "refused");
    await assert.rejects(refused.grade(null), /gate records but no state.json/, expect);
  }
});

test("grading refuses a Station that isn't a Sim, and a mission docked on another scenario", async () => {
  const real = simSetUp(false);
  await assert.rejects(real.grade(), /no answer key/);

  const other = simSetUp();
  const elsewhere = commit(other.stationPath, "src/v.txt", "other scenario");
  await assert.rejects(other.grade({ station: other.station, baseSha: elsewhere }), /docked at .*, but scenario v is/);
});
