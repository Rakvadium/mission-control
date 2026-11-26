import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Profile, readStation, type Station } from "./catalog.ts";
import { createDock, type Dock } from "./dock.ts";
import { checkEnvironment } from "./environment.ts";
import type { Forge } from "./forge.ts";
import { git } from "./git.ts";
import { gatherLandFacts, land, type ReviewVerdict } from "./land.ts";
import { type Harness, packKit } from "./kit.ts";
import { appendEntry, type LogPaths } from "./mission-log.ts";
import { type Exit, recover } from "./recovery.ts";
import { fix } from "./fix.ts";
import type { GateAttempt, TestTarget } from "./gate.ts";
import { reproduce } from "./reproduce.ts";
import { approveScope, requireScopeLock } from "./scope-lock.ts";
import { verify } from "./verify.ts";

export type Context = {
  readonly catalogDir: string;
  readonly docksRoot: string;
  readonly flightRecordsRoot: string;
  readonly scratchRoot: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly forge: (station: Station) => Forge;
  readonly crewHarness: Harness;
  readonly profile: Profile;
  readonly print: (line: string) => void;
};

type MissionState = {
  readonly missionId: string;
  readonly station: string;
  readonly dock: Dock;
  readonly pullRequest?: number;
};

const EXIT_FOR = { accepted: 0, refused: 1, infrastructure: 3, hold: 4, "safe-mode": 5 } as const;

const USAGE = `usage:
  mc dock <station> <mission-id> --brief <file>
  mc approve <mission-id> --allow <path-or-dir/**>...
  mc reproduce <mission-id> --check <check> --file <test file> --name <exact test name>
  mc fix <mission-id>
  mc push <mission-id>
  mc verify <mission-id>
  mc land <mission-id> --review <verdict.json> --go
  mc recover <mission-id> <landed|discard|scrub>`;

export async function main(argv: readonly string[], context: Context): Promise<number> {
  try {
    const { positionals, values } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        brief: { type: "string" },
        allow: { type: "string", multiple: true },
        review: { type: "string" },
        check: { type: "string" },
        file: { type: "string" },
        name: { type: "string" },
        go: { type: "boolean", default: false },
      },
    });
    const [command, first, second] = positionals;
    switch (command) {
      case "dock":
        if (values.allow !== undefined) {
          throw new Error("dock doesn't take --allow: the allowed files are set by mc approve after the Flight Director approves the pre-launch packet");
        }
        return dock(context, need(first, "station"), need(second, "mission-id"), need(values.brief, "--brief"));
      case "approve":
        return approve(context, need(first, "mission-id"), values.allow ?? []);
      case "reproduce":
        return await runReproduce(context, need(first, "mission-id"), {
          check: need(values.check, "--check"),
          file: need(values.file, "--file"),
          name: need(values.name, "--name"),
        });
      case "fix":
        return await runFix(context, need(first, "mission-id"));
      case "push":
        return await push(context, need(first, "mission-id"));
      case "verify":
        return await runVerify(context, need(first, "mission-id"));
      case "land":
        return await runLand(context, need(first, "mission-id"), need(values.review, "--review"), values.go);
      case "recover":
        return await runRecover(context, need(first, "mission-id"), exitOf(second));
      default:
        context.print(USAGE);
        return 2;
    }
  } catch (error) {
    context.print(`error: ${(error as Error).message}`);
    return 1;
  }
}

function dock(context: Context, stationName: string, missionId: string, briefFile: string): number {
  const station = readStation(context.catalogDir, stationName);
  const brief = readFileSync(briefFile, "utf8");
  const created = createDock({
    missionId,
    station: station.name,
    stationPath: station.path,
    baseBranch: station.baseBranch,
    docksRoot: context.docksRoot,
  });
  mkdirSync(join(created.path, ".mission"), { recursive: true });
  writeFileSync(join(created.path, ".mission", "brief.md"), brief);
  packKit(created.path, context.crewHarness);
  const state: MissionState = { missionId, station: station.name, dock: created };
  writeState(context, state);
  appendEntry(logPaths(context, state), missionId, "docked", {
    baseSha: created.baseSha,
    branch: created.branch,
    crewHarness: context.crewHarness,
  });
  context.print(`docked ${missionId} at ${created.path} on ${created.branch} from ${created.baseSha}, packed for ${context.crewHarness}`);
  return 0;
}

function approve(context: Context, missionId: string, allowedFiles: readonly string[]): number {
  const state = readState(context, missionId);
  const station = readStation(context.catalogDir, state.station);
  const brief = readFileSync(join(state.dock.path, ".mission", "brief.md"));
  git(station.path, ["fetch", "--quiet", "origin", station.baseBranch]);
  const baseSha = git(state.dock.path, ["merge-base", "HEAD", `origin/${station.baseBranch}`]);
  const lock = approveScope(recordsDir(context, missionId), {
    briefDigest: `sha256:${createHash("sha256").update(brief).digest("hex")}`,
    baseSha,
    allowedFiles,
  });
  appendEntry(logPaths(context, state), missionId, "approved", lock);
  context.print(`Scope Lock ${lock.id} for ${missionId}: base ${baseSha}, allowed ${allowedFiles.join(", ")}`);
  return 0;
}

async function runReproduce(context: Context, missionId: string, target: TestTarget): Promise<number> {
  const state = readState(context, missionId);
  const station = readStation(context.catalogDir, state.station);
  const lock = requireScopeLock(recordsDir(context, missionId), missionId);
  const attempt = await reproduce({
    missionId,
    lock,
    recordsDir: recordsDir(context, missionId),
    station,
    dockPath: state.dock.path,
    target,
    env: checkEnvironment(context.env, station.env),
    scratchRoot: context.scratchRoot,
    retryBudget: context.profile.retryBudget,
  });
  appendEntry(logPaths(context, state), missionId, "reproduce", { verdict: attempt.verdict, head: attempt.head, reasons: attempt.reasons });
  printAttempt(context, "Reproduce", attempt, lock.id);
  return EXIT_FOR[attempt.verdict];
}

async function runFix(context: Context, missionId: string): Promise<number> {
  const state = readState(context, missionId);
  const station = readStation(context.catalogDir, state.station);
  const lock = requireScopeLock(recordsDir(context, missionId), missionId);
  const attempt = await fix({
    missionId,
    lock,
    recordsDir: recordsDir(context, missionId),
    evidenceRoot: context.flightRecordsRoot,
    station,
    dockPath: state.dock.path,
    env: checkEnvironment(context.env, station.env),
    scratchRoot: context.scratchRoot,
    retryBudget: context.profile.retryBudget,
  });
  appendEntry(logPaths(context, state), missionId, "fix", { verdict: attempt.verdict, head: attempt.head, reasons: attempt.reasons });
  printAttempt(context, "Fix", attempt, lock.id);
  return EXIT_FOR[attempt.verdict];
}

function printAttempt(context: Context, gate: string, attempt: GateAttempt, scopeLockId: number): void {
  for (const step of attempt.steps) {
    context.print(`${step.outcome === step.expected ? "ok  " : "FAIL"} ${step.name}: ${step.outcome} (expected ${step.expected})`);
  }
  for (const reason of attempt.reasons) {
    context.print(`  - ${reason}`);
  }
  context.print(`${gate} ${attempt.verdict} at ${attempt.head} under Scope Lock ${scopeLockId}`);
}

async function push(context: Context, missionId: string): Promise<number> {
  const state = readState(context, missionId);
  const station = readStation(context.catalogDir, state.station);
  requireScopeLock(recordsDir(context, missionId), missionId);
  git(state.dock.path, ["push", "--quiet", "--set-upstream", "origin", state.dock.branch]);
  if (state.pullRequest === undefined) {
    const title = readFileSync(join(state.dock.path, ".mission", "brief.md"), "utf8").split(/\r?\n/).find(Boolean) ?? missionId;
    const pullRequest = await context.forge(station).openPullRequest(state.dock.branch, station.baseBranch, title, `Mission ${missionId}`);
    writeState(context, { ...state, pullRequest });
    appendEntry(logPaths(context, state), missionId, "pushed", { pullRequest });
    context.print(`pushed ${state.dock.branch} and opened PR #${pullRequest}`);
  } else {
    appendEntry(logPaths(context, state), missionId, "pushed", { pullRequest: state.pullRequest });
    context.print(`pushed ${state.dock.branch} to PR #${state.pullRequest}`);
  }
  return 0;
}

async function runVerify(context: Context, missionId: string): Promise<number> {
  const state = readState(context, missionId);
  const station = readStation(context.catalogDir, state.station);
  const lock = requireScopeLock(recordsDir(context, missionId), missionId);
  const sha = git(state.dock.path, ["rev-parse", "HEAD"]);
  const { evidence, evidencePath, cleanupError } = await verify({
    missionId,
    scopeLockId: lock.id,
    briefDigest: lock.briefDigest,
    stationPath: station.path,
    sha,
    baseSha: lock.baseSha,
    setup: station.setup,
    checks: station.checks,
    env: checkEnvironment(context.env, station.env),
    scratchRoot: context.scratchRoot,
    evidenceRoot: context.flightRecordsRoot,
  });
  appendEntry(logPaths(context, state), missionId, "verified", { sha, verdict: evidence.verdict, evidencePath });
  for (const entry of evidence.steps) {
    const changed = entry.checkoutChanged === undefined ? "" : ` (changed the checkout: ${entry.checkoutChanged.paths.join(", ") || "HEAD moved"})`;
    context.print(`${entry.result.outcome.padEnd(11)} ${entry.result.name}${changed}`);
  }
  context.print(`${evidence.verdict} at ${sha}; evidence: ${evidencePath}`);
  if (cleanupError !== undefined) {
    context.print(`warning: ${cleanupError}`);
  }
  return evidence.verdict === "passed" ? 0 : 1;
}

async function runLand(context: Context, missionId: string, reviewFile: string, go: boolean): Promise<number> {
  const state = readState(context, missionId);
  const station = readStation(context.catalogDir, state.station);
  const lock = requireScopeLock(recordsDir(context, missionId), missionId);
  if (state.pullRequest === undefined) {
    throw new Error(`mission ${missionId} has no pull request; run mc push first`);
  }
  const review = JSON.parse(readFileSync(reviewFile, "utf8")) as ReviewVerdict;
  const facts = gatherLandFacts({
    stationPath: station.path,
    baseBranch: station.baseBranch,
    headSha: git(state.dock.path, ["rev-parse", "HEAD"]),
    missionId,
    scopeLockId: lock.id,
    briefDigest: lock.briefDigest,
    evidenceRoot: context.flightRecordsRoot,
    review,
    allowedFiles: lock.allowedFiles,
    flightDirectorGo: go,
  });
  const result = await land(facts, state.pullRequest, context.forge(station));
  appendEntry(logPaths(context, state), missionId, result.landed ? "landed" : "land-refused", result);
  if (result.landed) {
    context.print(`landed PR #${state.pullRequest} as ${result.mergedSha}`);
    return 0;
  }
  context.print("land refused:");
  for (const reason of result.reasons) {
    context.print(`  - ${reason}`);
  }
  return 1;
}

async function runRecover(context: Context, missionId: string, exit: Exit): Promise<number> {
  const state = readState(context, missionId);
  const station = readStation(context.catalogDir, state.station);
  const { archive } = await recover({
    dock: state.dock,
    docksRoot: context.docksRoot,
    flightRecordsRoot: context.flightRecordsRoot,
    log: logPaths(context, state),
    exit,
    forge: context.forge(station),
    ...(state.pullRequest === undefined ? {} : { pullRequest: state.pullRequest }),
  });
  context.print(`recovered ${missionId} (${exit}); records archived at ${archive}`);
  return 0;
}

function recordsDir(context: Context, missionId: string): string {
  return join(context.flightRecordsRoot, missionId);
}

function logPaths(context: Context, state: MissionState): LogPaths {
  return {
    log: join(state.dock.path, ".mission", "mission.log"),
    anchor: join(recordsDir(context, state.missionId), "mission.anchor"),
    lock: join(recordsDir(context, state.missionId), "mission.log.lock"),
  };
}

function readState(context: Context, missionId: string): MissionState {
  return JSON.parse(readFileSync(join(recordsDir(context, missionId), "state.json"), "utf8")) as MissionState;
}

function writeState(context: Context, state: MissionState): void {
  const directory = recordsDir(context, state.missionId);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, "state.json");
  writeFileSync(`${path}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}

function need<T>(value: T | undefined, name: string): T {
  if (value === undefined) {
    throw new Error(`missing ${name}\n${USAGE}`);
  }
  return value;
}

function exitOf(value: string | undefined): Exit {
  if (value === "landed" || value === "discard" || value === "scrub") {
    return value;
  }
  throw new Error(`recover needs landed, discard or scrub\n${USAGE}`);
}
