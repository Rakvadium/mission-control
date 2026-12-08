import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import type { Context } from "../runner/cli.ts";
import { recordAttempt } from "../runner/gate.ts";
import { writeLandRecord } from "../runner/land.ts";
import { appendEntry } from "../runner/mission-log.ts";
import { recordReview } from "../runner/review.ts";
import { approveScope } from "../runner/scope-lock.ts";
import { flightLog, flightPlan } from "./flight.ts";
import { ItemError } from "./items.ts";

const home = resolve(import.meta.dirname, "..", "..");

function copyHome(): string {
  const root = join(mkdtempSync(join(tmpdir(), "flight-")), "mission-control");
  cpSync(home, root, { recursive: true, filter: (src) => !relative(home, src).split(sep).some((part) => [".git", ".claude", "node_modules", "backups", ".trash"].includes(part)) });
  return root;
}

function at<T>(iso: string, work: () => T): T {
  const Real = Date;
  const fixed = Real.parse(iso);
  globalThis.Date = class extends Real {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(fixed);
      else super(...(args as [string]));
    }
    static override now(): number {
      return fixed;
    }
  } as DateConstructor;
  try {
    return work();
  } finally {
    globalThis.Date = Real;
  }
}

const SHA = (c: string): string => c.repeat(40);

function landedMission(flightRecordsRoot: string, missionId: string): void {
  const records = join(flightRecordsRoot, missionId);
  const archive = join(records, "mission");
  mkdirSync(archive, { recursive: true });
  writeFileSync(join(records, "state.json"), JSON.stringify({ missionId, station: "site", dock: { path: join(flightRecordsRoot, "..", "gone") }, pullRequest: 7 }));
  const paths = { log: join(archive, "mission.log"), anchor: join(records, "mission.anchor"), lock: join(records, "mission.log.lock") };
  const base = { missionId, scopeLockId: 1, steps: [], flakes: [] };
  at("2026-11-20T10:00:00Z", () => appendEntry(paths, missionId, "docked", { branch: `mission/${missionId}`, baseSha: SHA("0"), crewHarness: "claude-code" }));
  const lock = at("2026-11-20T10:04:00Z", () => approveScope(records, { briefDigest: "sha256:b", baseSha: SHA("0"), allowedFiles: ["src/**"] }));
  at("2026-11-20T10:04:00Z", () => appendEntry(paths, missionId, "approved", lock));
  at("2026-11-20T10:10:00Z", () => recordAttempt(records, { ...base, gate: "reproduce", head: SHA("1"), verdict: "accepted", reasons: [], charged: false }));
  at("2026-11-20T10:20:00Z", () => recordAttempt(records, { ...base, gate: "fix", head: SHA("2"), verdict: "refused", reasons: ["lint must pass"], charged: true }));
  at("2026-11-20T10:30:00Z", () => recordAttempt(records, { ...base, gate: "fix", head: SHA("3"), verdict: "accepted", reasons: [], charged: false, record: { sha: SHA("3"), reproduceCommit: SHA("1"), testsChanged: false, evidencePath: "e.json" } }));
  at("2026-11-20T10:31:00Z", () => appendEntry(paths, missionId, "pushed", { pullRequest: 7 }));
  const review = { missionId, scopeLockId: 1, briefDigest: "sha256:b", threadId: "t-1", crewProvider: "anthropic", reviewerProvider: "openai", nonBlocking: [] };
  at("2026-11-20T10:40:00Z", () => recordReview(records, { ...review, sha: SHA("3"), verdict: "request-changes", blocking: [{ summary: "handles only ASCII", file: "src/a.ts" }] }));
  at("2026-11-20T10:50:00Z", () => recordAttempt(records, { ...base, gate: "fix", head: SHA("4"), verdict: "accepted", reasons: [], charged: false, record: { sha: SHA("4"), reproduceCommit: SHA("1"), testsChanged: false, evidencePath: "e.json" } }));
  at("2026-11-20T10:55:00Z", () => recordReview(records, { ...review, sha: SHA("4"), verdict: "approve", blocking: [] }));
  const land = { pullRequest: 7, headSha: SHA("4"), mergedSha: SHA("5"), evidencePath: "e.json", mergedBy: "runner" as const };
  writeLandRecord(records, land);
  at("2026-11-20T11:00:00Z", () => appendEntry(paths, missionId, "landed", land));
  at("2026-11-20T11:05:00Z", () => appendEntry(paths, missionId, "recovery", { exit: "landed" }));
  writeFileSync(join(archive, "mission-report.md"), "# Mission Report\n");
}

function context(root: string): Context {
  const catalogDir = join(root, "stations");
  mkdirSync(catalogDir, { recursive: true });
  writeFileSync(join(catalogDir, "site.md"), `# site\n\nA Sim.\n\n\`\`\`json\n${JSON.stringify({ repository: "o/site", path: root, baseBranch: "main", sim: true })}\n\`\`\`\n`);
  return { flightRecordsRoot: join(root, "flight-records"), catalogDir } as Context;
}

test("the Flight Plan places every Profile Stage on the Crew Roster's lanes and matches Mission Control's real files", () => {
  const plan = flightPlan(home);
  const roster = JSON.parse(readFileSync(join(home, "ground-support", "crew-roster.json"), "utf8")) as Record<string, { provider: string; model: string }>;
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.lanes.map((l) => l.label), ["Flight Director", "CAPCOM", "Crew", "Reviewer", "Runner"]);
  assert.deepEqual(plan.lanes.slice(1, 4).map((l) => [l.provider, l.model]), ["capcom", "crew", "reviewer"].map((k) => [roster[k]?.provider, roster[k]?.model]));
  assert.deepEqual(plan.steps.filter((s) => s.kind === "gate").map((s) => [s.label, s.lane, s.runs[0], s.stage?.name]), [
    ["Reproduce", "runner", "mc reproduce", "Reproduce"],
    ["Fix", "runner", "mc fix", "Verify"],
    ["Review", "runner", "mc review", "Independent Review"],
  ]);
  assert.deepEqual(plan.steps.filter((s) => s.kind === "hold").map((s) => [s.label, s.lane, s.runs[0]]), [
    ["Pre-launch approval", "flight-director", "mc approve"],
    ["Go to land", "flight-director", "mc land"],
  ]);
  const land = plan.steps.find((s) => s.id === "land");
  assert.deepEqual(land?.enforces.map((r) => r.title), ["Land only on the Flight Director's Go", "Verified before Land"]);
  assert.match(land?.enforces[1]?.enforcedBy ?? "", /Land gate/);
  assert.deepEqual(plan.steps.find((s) => s.id === "explore")?.fills.map((t) => t.path), ["templates/pre-launch-packet.md"]);
  assert.deepEqual(plan.steps.find((s) => s.id === "verify")?.writes, ["gates/", "evidence/", "mission.log: fix"]);
  assert.deepEqual(plan.edges.filter((e) => e.kind === "refuse").map((e) => [e.from, e.to, e.label]), [
    ["reproduce", "test", "Recycle to Reproduce"],
    ["verify", "fix", "Recycle to Fix"],
    ["review", "fix", "Recycle to Fix"],
    ["land", "fix", "Changes → Fix"],
    ["approve", "recover", "Rejection → Recovery"],
  ]);
  assert.deepEqual(plan.edges.filter((e) => e.kind === "hold").map((e) => e.from), ["reproduce", "verify", "review"]);
  assert.equal(plan.edges.filter((e) => e.kind === "main").length, plan.steps.length - 1);
  assert.equal(plan.retryBudget, 3);
  assert.ok(plan.budgets.some((b) => b.limit === "Review rounds" && b.value.startsWith("2")));
});

test("the Flight Plan reports a Stage, Flight Rule, command or record that no longer matches what it shows", () => {
  const root = copyHome();
  const profile = join(root, "profiles", "bug-fix.md");
  const edited = readFileSync(profile, "utf8")
    .replace("**Verify**", "**Check**")
    .replace("| Built-in Hold: Land now", "| Automatic: Land now")
    .replace("| Crew | — | — |", "| Crew | Automatic (`mc fix`) | — |")
    .replace("Automatic (`mc reproduce`)", "Automatic (mc reproduce)");
  writeFileSync(profile, edited);
  rmSync(join(root, "flight-rules", "no-push-to-main.md"));
  const cli = join(root, "ground-support", "runner", "cli.ts");
  writeFileSync(cli, readFileSync(cli, "utf8").replace(/ {2}mc push <mission-id>/, "  mc push-x <mission-id>"));
  const land = join(root, "ground-support", "runner", "land.ts");
  const source = readFileSync(land, "utf8");
  const writer = source.lastIndexOf('"land.json"');
  writeFileSync(land, `${source.slice(0, writer)}"landed.json"${source.slice(writer + '"land.json"'.length)}`);
  const plan = flightPlan(root);
  assert.deepEqual(plan.problems, [
    "profiles/bug-fix.md has no Stage named Verify",
    "the runner has no mc push",
    "flight-rules/no-push-to-main.md is missing",
    "the runner never writes land.json",
    "profiles/bug-fix.md names no mc command for the Reproduce gate",
    "profiles/bug-fix.md makes Fix an automatic gate, which the Flight Plan doesn't draw",
    "profiles/bug-fix.md Stage 5, Check, has no place on the Flight Plan",
    "profiles/bug-fix.md makes Validate + Land an automatic gate, which the Flight Plan doesn't draw",
    "profiles/bug-fix.md doesn't make Validate + Land a Built-in Hold",
    "profiles/bug-fix.md names no mc command for the Validate + Land gate",
  ]);
});

test("the Flight Plan reports an unreadable Crew Roster and a retry budget the runner would refuse", () => {
  const root = copyHome();
  writeFileSync(join(root, "ground-support", "crew-roster.json"), "{ not json");
  const profile = join(root, "profiles", "bug-fix.md");
  writeFileSync(profile, readFileSync(profile, "utf8").replace('"retryBudget": 3', '"retryBudget": 2.5'));
  const plan = flightPlan(root);
  assert.deepEqual(plan.lanes.map((l) => l.id), ["flight-director", "runner"]);
  assert.equal(plan.retryBudget, null);
  assert.match(plan.problems[0] ?? "", /has no retryBudget/);
  assert.match(plan.problems[1] ?? "", /crew-roster\.json can't be read/);
  writeFileSync(join(root, "ground-support", "crew-roster.json"), "null");
  assert.match(flightPlan(root).problems[1] ?? "", /crew-roster\.json can't be read: expected an object of roles/);
  writeFileSync(join(root, "ground-support", "crew-roster.json"), '{ "crew": null, "reviewer": { "provider": "openai" } }');
  assert.deepEqual(flightPlan(root).lanes.map((l) => l.id), ["flight-director", "reviewer", "runner"]);
});

test("a mission's Flight Log places each recorded event on its lane by the runner's timestamps", () => {
  const root = mkdtempSync(join(tmpdir(), "flight-"));
  const ctx = context(root);
  landedMission(ctx.flightRecordsRoot, "m-1");
  const log = flightLog(ctx, "m-1");
  assert.ok(log);
  assert.deepEqual(log.events.map((e) => [e.minutes, e.lane, e.tone, e.title]), [
    [0, "capcom", "done", "Docked"],
    [4, "flight-director", "done", "Pre-launch approved · Scope Lock 1"],
    [10, "runner", "done", "Reproduce accepted"],
    [20, "runner", "refused", "Fix refused"],
    [30, "runner", "done", "Fix accepted"],
    [31, "capcom", "done", "Pushed · PR #7"],
    [40, "reviewer", "refused", "Review request-changes"],
    [50, "runner", "done", "Fix accepted"],
    [55, "reviewer", "done", "Review approve"],
    [60, "flight-director", "done", `Landed as ${SHA("5").slice(0, 7)}`],
    [65, "capcom", "done", "Recovered · landed"],
  ]);
  assert.deepEqual(log.events[3]?.detail.slice(0, 2), ["lint must pass", `head ${SHA("2").slice(0, 7)} · Scope Lock 1`]);
  assert.equal(log.events[6]?.detail[0], "blocking: handles only ASCII (src/a.ts)");
  assert.equal(log.events[0]?.source, "mission.log #1");
  assert.deepEqual([log.station, log.sim, log.stage, log.pullRequest, log.fixRuns, log.reviewRounds, log.problems], ["site", true, "recovered", 7, 3, 2, []]);
});

test("a Flight Log names each accepted Stage with its place in the Flight Plan", () => {
  const root = mkdtempSync(join(tmpdir(), "flight-"));
  const ctx = context(root);
  landedMission(ctx.flightRecordsRoot, "m-1");
  const records = join(ctx.flightRecordsRoot, "m-1");
  const base = { missionId: "m-1", scopeLockId: 1, steps: [], flakes: [], reasons: [] };
  at("2026-11-20T10:12:00Z", () => recordAttempt(records, { ...base, gate: "stage", head: SHA("6"), verdict: "refused", charged: true }));
  at("2026-11-20T10:14:00Z", () => recordAttempt(records, { ...base, gate: "stage", head: SHA("7"), verdict: "accepted", charged: false, record: { sha: SHA("7"), stage: 1, stages: 2 } }));
  const titles = flightLog(ctx, "m-1")?.events.map((e) => e.title) ?? [];
  assert.deepEqual(titles.slice(2, 5), ["Reproduce accepted", "Stage refused", "Stage 1 of 2 accepted"]);
});

test("a Flight Log keeps the gate and review records when the Mission Log fails its chain, and refuses an unsafe mission id", () => {
  const root = mkdtempSync(join(tmpdir(), "flight-"));
  const ctx = context(root);
  landedMission(ctx.flightRecordsRoot, "m-1");
  writeFileSync(join(ctx.flightRecordsRoot, "m-1", "mission", "mission.log"), "");
  const log = flightLog(ctx, "m-1");
  assert.match(log?.problems[0] ?? "", /Mission Log can't be read/);
  assert.deepEqual(log?.events.map((e) => e.lane), ["flight-director", "runner", "runner", "runner", "reviewer", "runner", "reviewer"]);
  assert.equal(flightLog(ctx, "m-2"), undefined);
  assert.throws(() => flightLog(ctx, "../m-1"), ItemError);
});

test("a Flight Log reports corrupt or partial records and still shows every event it can read", () => {
  const root = mkdtempSync(join(tmpdir(), "flight-"));
  const ctx = context(root);
  landedMission(ctx.flightRecordsRoot, "m-1");
  const records = join(ctx.flightRecordsRoot, "m-1");
  const [gate] = readdirSync(join(records, "gates")).sort();
  const [review] = readdirSync(join(records, "reviews")).sort();
  writeFileSync(join(records, "gates", gate!), "{ torn");
  writeFileSync(join(records, "reviews", review!), JSON.stringify({ verdict: "request-changes", blocking: "none" }));
  writeFileSync(join(records, "kit.json"), "not json");
  const log = flightLog(ctx, "m-1");
  assert.ok(log);
  assert.equal(log.stage, "unreadable");
  assert.ok(log.problems.some((p) => p.startsWith(`gates/${gate} can't be read`)));
  assert.ok(log.problems.includes(`reviews/${review} has no timestamp`));
  assert.deepEqual(log.events.map((e) => e.title), [
    "Docked",
    "Pre-launch approved · Scope Lock 1",
    "Fix refused",
    "Fix accepted",
    "Pushed · PR #7",
    "Fix accepted",
    "Review approve",
    `Landed as ${SHA("5").slice(0, 7)}`,
    "Recovered · landed",
  ]);
});

test("the Studio serves the Flight Plan and a mission's Flight Log read-only from Flight Records", async () => {
  const root = copyHome();
  const flightRecords = join(root, "..", "flight-records");
  landedMission(flightRecords, "m-1");
  const before = readFileSync(join(flightRecords, "m-1", "mission.anchor"), "utf8");
  const server = spawn(process.execPath, [join(root, "ground-support", "studio", "server.ts")], { env: { ...process.env, MC_STUDIO_PORT: "0" } });
  try {
    let output = "";
    while (!/http:\/\/localhost:\d+/.test(output)) {
      const [chunk] = (await once(server.stdout, "data")) as [Buffer];
      output += chunk.toString();
    }
    const base = output.match(/http:\/\/localhost:\d+/)![0];
    const plan = (await (await fetch(`${base}/api/flight-plan`)).json()) as { problems: string[]; steps: unknown[]; profiles: string[] };
    assert.deepEqual([plan.problems, plan.steps.length], [[], 13]);
    assert.ok(plan.profiles.includes("quick-fix") && plan.profiles.includes("pathfinder"));
    const quick = (await (await fetch(`${base}/api/flight-plan?profile=quick-fix`)).json()) as { profile: { name: string }; problems: string[]; steps: { id: string; kind: string }[]; lanes: { id: string }[] };
    assert.equal(quick.profile.name, "quick-fix");
    assert.deepEqual(quick.problems, []);
    assert.equal(quick.steps.some((s) => s.id === "review"), false);
    assert.equal(quick.lanes.some((l) => l.id === "reviewer"), false);
    assert.ok(quick.steps.some((s) => s.id === "gate-verify" && s.kind === "gate"));
    const res = await fetch(`${base}/api/flight-log?mission=m-1`);
    const log = (await res.json()) as { missionId: string; events: { title: string }[]; stage: string };
    assert.deepEqual([res.status, log.missionId, log.stage, log.events.length, log.events.at(-1)?.title], [200, "m-1", "recovered", 11, "Recovered · landed"]);
    const bad = await fetch(`${base}/api/flight-log?mission=..%2Fm-1`);
    assert.deepEqual([bad.status, await bad.json()], [400, { error: "a mission id is lowercase letters, digits and hyphens, at most 40" }]);
    const missing = await fetch(`${base}/api/flight-log?mission=m-9`);
    assert.deepEqual([missing.status, await missing.json()], [404, { error: "no such mission in Flight Records" }]);
    assert.equal(readFileSync(join(flightRecords, "m-1", "mission.anchor"), "utf8"), before);
  } finally {
    server.kill();
  }
});
