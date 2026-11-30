import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createDock, type Dock, removeDock } from "./dock.ts";
import { writeLandRecord } from "./land.ts";
import { appendEntry, type LogPaths, readLog } from "./mission-log.ts";
import { type Exit, recover, RecoveryRefused, type RecoverRequest } from "./recovery.ts";
import { makeStation, sh } from "./test-station.ts";

type Call = readonly [string, string | number];

function setUp(): { dock: Dock; request: (exit: Exit, extra?: Partial<RecoverRequest>) => RecoverRequest; calls: Call[]; root: string } {
  const { root, stationPath } = makeStation();
  const docksRoot = join(root, "docks");
  const dock = createDock({ missionId: "m-1", station: "site", stationPath, baseBranch: "main", docksRoot });
  const missionDir = join(dock.path, ".mission");
  mkdirSync(join(missionDir, "evidence"), { recursive: true });
  writeFileSync(join(missionDir, "brief.md"), "Goal: fix it");
  writeFileSync(join(missionDir, "evidence", "run.json"), "{}");
  const log: LogPaths = { log: join(missionDir, "mission.log"), anchor: join(docksRoot, "m-1.anchor"), lock: join(docksRoot, "m-1.log.lock") };
  appendEntry(log, "m-1", "docked", {});
  mkdirSync(join(root, "flight-records", "m-1"), { recursive: true });
  writeLandRecord(join(root, "flight-records", "m-1"), { pullRequest: 5, headSha: "a".repeat(40), mergedSha: "e".repeat(40), evidencePath: "/e.json", mergedBy: "runner" });
  const calls: Call[] = [];
  const forge = {
    closePullRequest: async (pullRequest: number) => void calls.push(["close", pullRequest]),
    deleteRemoteBranch: async (branch: string) => void calls.push(["delete", branch]),
  };
  return {
    dock,
    root,
    calls,
    request: (exit, extra = {}) => ({ dock, docksRoot, flightRecordsRoot: join(root, "flight-records"), log, exit, forge, ...extra }),
  };
}

function writeReport(dock: Dock): void {
  writeFileSync(join(dock.path, ".mission", "mission-report.md"), "Outcome: met");
}

test("Recovery after Land archives the records and anchor, confirms the copy, then undocks", async () => {
  const s = setUp();
  writeReport(s.dock);

  const { archive } = await recover(s.request("landed"));

  assert.deepEqual(readdirSync(archive).sort(), ["brief.md", "evidence", "mission-report.md", "mission.log"]);
  assert.equal(readFileSync(join(archive, "evidence", "run.json"), "utf8"), "{}");
  const archivedLog = readLog({ ...s.request("landed").log, log: join(archive, "mission.log") });
  assert.deepEqual(archivedLog.map((entry) => entry.kind), ["docked", "recovery"]);
  assert.equal(existsSync(s.dock.path), false);
  assert.equal(existsSync(join(s.request("landed").docksRoot, "site.lock")), false);
  assert.deepEqual(s.calls, []);
  assert.notEqual(sh(s.dock.stationPath, "branch", "--list", s.dock.branch), "");
});

test("Recovery refuses without a Mission Report, and leaves the Dock and archive untouched", async () => {
  const s = setUp();
  await assert.rejects(recover(s.request("landed")), RecoveryRefused);
  assert.equal(existsSync(s.dock.path), true);
  assert.equal(existsSync(join(s.root, "flight-records", "m-1", "mission")), false);
});

test("Abort --discard closes the PR and deletes the remote and local branches", async () => {
  const s = setUp();
  writeReport(s.dock);

  await recover(s.request("discard", { pullRequest: 7 }));

  assert.deepEqual(s.calls, [["close", 7], ["delete", "mission/m-1"]]);
  assert.equal(sh(s.dock.stationPath, "branch", "--list", s.dock.branch), "");
  assert.equal(existsSync(s.dock.path), false);
});

test("a Scrub before any PR deletes the branch without trying to close a PR", async () => {
  const s = setUp();
  writeReport(s.dock);
  await recover(s.request("scrub"));
  assert.deepEqual(s.calls, [["delete", "mission/m-1"]]);
});

test("an archive that doesn't match the Dock's records stops Recovery before undocking", async () => {
  const s = setUp();
  writeReport(s.dock);
  const archive = join(s.root, "flight-records", "m-1", "mission");
  mkdirSync(archive, { recursive: true });
  writeFileSync(join(archive, "stray.txt"), "left over");

  await assert.rejects(recover(s.request("landed")), /does not match/);
  assert.equal(existsSync(s.dock.path), true);
});

test("rerunning Recovery after it crashed past undocking finishes cleanly", async () => {
  const s = setUp();
  writeReport(s.dock);
  await recover(s.request("discard", { pullRequest: 7 }));

  await recover(s.request("discard", { pullRequest: 7 }));

  assert.equal(existsSync(join(s.root, "flight-records", "m-1", "mission", "mission-report.md")), true);
});

test("with the Dock gone and no archived Mission Report, Recovery refuses instead of claiming success", async () => {
  const s = setUp();
  removeDock(s.dock, s.request("landed").docksRoot);

  await assert.rejects(recover(s.request("landed")), /the Dock's records are gone and .* has no Mission Report/);
  assert.deepEqual(s.calls, []);
});

function trackRecords(s: ReturnType<typeof setUp>, remote: string): string {
  const records = join(s.root, "flight-records");
  sh(records, "init", "-q", "-b", "main");
  sh(records, "config", "user.name", "Runner");
  sh(records, "config", "user.email", "runner@example.invalid");
  sh(records, "commit", "-q", "--allow-empty", "-m", "start");
  sh(s.root, "init", "-q", "--bare", remote);
  sh(records, "remote", "add", "origin", remote);
  sh(records, "push", "-q", "-u", "origin", "main");
  return records;
}

test("Recovery commits and pushes Flight Records when they are a git repo with a remote", async () => {
  const s = setUp();
  writeReport(s.dock);
  const records = trackRecords(s, join(s.root, "records.git"));

  const { backup } = await recover(s.request("landed"));

  assert.equal(sh(join(s.root, "records.git"), "log", "-1", "--format=%s", "main"), "Recover m-1 (landed)");
  assert.equal(sh(join(s.root, "records.git"), "rev-parse", "main"), sh(records, "rev-parse", "HEAD"));
  assert.equal(sh(records, "status", "--porcelain"), "");
  assert.match(backup ?? "", /^pushed Flight Records at [0-9a-f]+$/);
});

test("a failed push of Flight Records still finishes Recovery and says so", async () => {
  const s = setUp();
  writeReport(s.dock);
  const records = trackRecords(s, join(s.root, "records.git"));
  sh(records, "remote", "set-url", "origin", join(s.root, "missing.git"));

  const { backup } = await recover(s.request("discard"));

  assert.equal(existsSync(s.dock.path), false);
  assert.equal(sh(records, "log", "-1", "--format=%s"), "Recover m-1 (discard)");
  assert.match(backup ?? "", /^Flight Records were not pushed: /);
});

test("Flight Records without git leave Recovery's result unchanged", async () => {
  const s = setUp();
  writeReport(s.dock);
  const result = await recover(s.request("landed"));
  assert.equal("backup" in result, false);
});
