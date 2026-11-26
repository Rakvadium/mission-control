import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { readStation, type Station } from "./catalog.ts";
import { createDock, type Dock } from "./dock.ts";
import { checkEnvironment } from "./environment.ts";
import type { Forge } from "./forge.ts";
import { git } from "./git.ts";
import { gatherLandFacts, land, type ReviewVerdict } from "./land.ts";
import { type Harness, packKit } from "./kit.ts";
import { appendEntry, type LogPaths } from "./mission-log.ts";
import { type Exit, recover } from "./recovery.ts";
import { verify } from "./verify.ts";

export type Context = {
  readonly catalogDir: string;
  readonly docksRoot: string;
  readonly flightRecordsRoot: string;
  readonly scratchRoot: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly forge: (station: Station) => Forge;
  readonly crewHarness: Harness;
  readonly print: (line: string) => void;
};

type MissionState = {
  readonly missionId: string;
  readonly station: string;
  readonly briefDigest: string;
  readonly allowedFiles: readonly string[];
  readonly dock: Dock;
  readonly pullRequest?: number;
};

const USAGE = `usage:
  mc dock <station> <mission-id> --brief <file> --allow <path-or-dir/**>...
  mc push <mission-id>
  mc verify <mission-id>
  mc land <mission-id> --review <verdict.json> --go
  mc recover <mission-id> <landed|discard|scrub>`;

export async function main(argv: readonly string[], context: Context): Promise<number> {
  const { positionals, values } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      brief: { type: "string" },
      allow: { type: "string", multiple: true },
      review: { type: "string" },
      go: { type: "boolean", default: false },
    },
  });
  const [command, first, second] = positionals;
  try {
    switch (command) {
      case "dock":
        return dock(context, need(first, "station"), need(second, "mission-id"), need(values.brief, "--brief"), values.allow ?? []);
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

function dock(context: Context, stationName: string, missionId: string, briefFile: string, allowedFiles: readonly string[]): number {
  if (allowedFiles.length === 0) {
    throw new Error("--allow is required: name the files this mission may change");
  }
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
  const state: MissionState = {
    missionId,
    station: station.name,
    briefDigest: `sha256:${createHash("sha256").update(brief).digest("hex")}`,
    allowedFiles,
    dock: created,
  };
  writeState(context, state);
  appendEntry(logPaths(context, state), missionId, "docked", {
    baseSha: created.baseSha,
    branch: created.branch,
    crewHarness: context.crewHarness,
  });
  context.print(`docked ${missionId} at ${created.path} on ${created.branch} from ${created.baseSha}, packed for ${context.crewHarness}`);
  return 0;
}

async function push(context: Context, missionId: string): Promise<number> {
  const state = readState(context, missionId);
  const station = readStation(context.catalogDir, state.station);
  git(state.dock.path, ["push", "--quiet", "--set-upstream", "origin", state.dock.branch]);
  if (state.pullRequest === undefined) {
    const title = readFileSync(join(state.dock.path, ".mission", "brief.md"), "utf8").split(/\r?\n/).find(Boolean) ?? missionId;
    const pullRequest = await context.forge(station).openPullRequest(state.dock.branch, station.baseBranch, title, `Mission ${missionId}`);
    writeState(context, { ...state, pullRequest });
    appendEntry(logPaths(context, state), missionId, "pushed", { pullRequest });
    context.print(`pushed ${state.dock.branch} and opened draft PR #${pullRequest}`);
  } else {
    appendEntry(logPaths(context, state), missionId, "pushed", { pullRequest: state.pullRequest });
    context.print(`pushed ${state.dock.branch} to PR #${state.pullRequest}`);
  }
  return 0;
}

async function runVerify(context: Context, missionId: string): Promise<number> {
  const state = readState(context, missionId);
  const station = readStation(context.catalogDir, state.station);
  const sha = git(state.dock.path, ["rev-parse", "HEAD"]);
  const { evidence, evidencePath, cleanupError } = await verify({
    missionId,
    briefDigest: state.briefDigest,
    stationPath: station.path,
    sha,
    baseSha: state.dock.baseSha,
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
  if (state.pullRequest === undefined) {
    throw new Error(`mission ${missionId} has no pull request; run mc push first`);
  }
  const review = JSON.parse(readFileSync(reviewFile, "utf8")) as ReviewVerdict;
  const facts = gatherLandFacts({
    stationPath: station.path,
    baseBranch: station.baseBranch,
    headSha: git(state.dock.path, ["rev-parse", "HEAD"]),
    missionId,
    briefDigest: state.briefDigest,
    evidenceRoot: context.flightRecordsRoot,
    review,
    allowedFiles: state.allowedFiles,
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
