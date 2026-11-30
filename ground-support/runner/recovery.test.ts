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

function trackRecords(s: ReturnType<typeof setUp>, remote?: string): string {
  const records = join(s.root, "flight-records");
  sh(records, "init", "-q", "-b", "main");
  sh(records, "config", "user.useConfigOnly", "true");
  sh(records, "config", "commit.gpgsign", "true");
  if (remote !== undefined) {
    sh(s.root, "init", "-q", "--bare", remote);
    sh(records, "remote", "add", "backup", remote);
  }
  return records;
}

test("Recovery commits Flight Records as the runner and pushes them, setting the upstream", async () => {
  const s = setUp();
  writeReport(s.dock);
  const remote = join(s.root, "records.git");
  const records = trackRecords(s, remote);

  const { backup } = await recover(s.request("landed"));

  assert.equal(sh(remote, "log", "-1", "--format=%s %an", "main"), "Recover m-1 (landed) Mission Control runner");
  assert.equal(sh(remote, "rev-parse", "main"), sh(records, "rev-parse", "HEAD"));
  assert.equal(sh(records, "rev-parse", "--abbrev-ref", "@{u}"), "backup/main");
  assert.equal(sh(records, "status", "--porcelain"), "");
  assert.match(backup ?? "", /^pushed Flight Records at [0-9a-f]+$/);
});

test("a failed push of Flight Records still finishes Recovery, and a rerun pushes the commit it left", async () => {
  const s = setUp();
  writeReport(s.dock);
  const remote = join(s.root, "records.git");
  const records = trackRecords(s, remote);
  sh(records, "remote", "set-url", "backup", join(s.root, "missing.git"));

  const { backup } = await recover(s.request("discard"));

  assert.equal(existsSync(s.dock.path), false);
  assert.equal(sh(records, "log", "-1", "--format=%s"), "Recover m-1 (discard)");
  assert.match(backup ?? "", /^Flight Records were not pushed: \S/);

  sh(records, "remote", "set-url", "backup", remote);
  const rerun = await recover(s.request("discard"));
  assert.equal(sh(remote, "log", "-1", "--format=%s", "main"), "Recover m-1 (discard)");
  assert.match(rerun.backup ?? "", /^pushed Flight Records at /);
});

test("Flight Records without git, or with no remote, leave Recovery's result unchanged and commit nothing", async () => {
  const plain = setUp();
  writeReport(plain.dock);
  assert.equal("backup" in (await recover(plain.request("landed"))), false);

  const local = setUp();
  writeReport(local.dock);
  const records = trackRecords(local);
  assert.equal("backup" in (await recover(local.request("landed"))), false);
  assert.throws(() => sh(records, "rev-parse", "HEAD"));
});

test("a Flight Records branch that already tracks a remote keeps pushing there, even with an origin", async () => {
  const s = setUp();
  writeReport(s.dock);
  const remote = join(s.root, "records.git");
  const records = trackRecords(s, remote);
  sh(records, "remote", "add", "origin", join(s.root, "missing.git"));
  sh(records, "config", "branch.main.remote", "backup");
  sh(records, "config", "branch.main.merge", "refs/heads/main");

  const { backup } = await recover(s.request("landed"));

  assert.match(backup ?? "", /^pushed Flight Records at /);
  assert.equal(sh(remote, "log", "-1", "--format=%s", "main"), "Recover m-1 (landed)");
});
