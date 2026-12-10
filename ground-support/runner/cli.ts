import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { normalizeProfile, type PinnedStation, type Profile, type ProfileSettings, readPinnedStation, readProfile, readStation, type Station, UNPINNED_PROFILE } from "./catalog.ts";
import { createDock, type Dock, MISSION_ID, removeDock } from "./dock.ts";
import { checkEnvironment } from "./environment.ts";
import type { Forge } from "./forge.ts";
import { git } from "./git.ts";
import { gatherLandFacts, land, type LandRecord, readLandRecord, writeLandRecord } from "./land.ts";
import { crewKickoff, type Harness, kitManifest, packKit } from "./kit.ts";
import { appendEntry, type LogEntry, type LogPaths, readLog } from "./mission-log.ts";
import { decideHold, diffStats, parseHoldPolicy } from "./policy.ts";
import { type Exit, recover } from "./recovery.ts";
import { fix } from "./fix.ts";
import { acceptedAttempts, budgetWindow, failedAttempts, finalGate, GATE_KINDS, type GateAttempt, gateAttempts, type GateKind, nextGate, type TestTarget, verifiedAt } from "./gate.ts";
import { reproduce } from "./reproduce.ts";
import { stage } from "./stage.ts";
import { gradeMission, readScenario, resetScenario } from "./sim.ts";
import { parseVerdict, recordReview, storedReviews } from "./review.ts";
import { approveScope, type FlightPlan, requireScopeLock } from "./scope-lock.ts";
import { type MissionStatus, missionStatus, type RoleThreads, unreadableStatus } from "./status.ts";
import { verifyGate } from "./verify-gate.ts";

export type Context = {
  readonly missionControl: string;
  readonly simKeys: string;
  readonly catalogDir: string;
  readonly docksRoot: string;
  readonly flightRecordsRoot: string;
  readonly scratchRoot: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly forge: (station: Station) => Forge;
  readonly roster: { readonly crew: { readonly provider: string; readonly harness: Harness }; readonly reviewer: { readonly provider: string } };
  readonly print: (line: string) => void;
};

type MissionState = {
  readonly missionId: string;
  readonly station: string;
  readonly pinnedStation?: PinnedStation;
  readonly profile?: Profile;
  readonly dock: Dock;
  readonly pullRequest?: number;
  readonly workflowRunId?: string;
  readonly threads?: RoleThreads;
};

type TestArgs = { readonly check?: string; readonly file?: string; readonly name?: string };

const SUBMIT_GATE: Readonly<Record<GateKind, (context: Context, missionId: string, test: TestArgs) => Promise<number>>> = {
  reproduce: (context, missionId, test) => runReproduce(context, missionId, { check: need(test.check, "--check"), file: need(test.file, "--file"), name: need(test.name, "--name") }),
  stage: (context, missionId) => runStage(context, missionId),
  fix: (context, missionId) => runFix(context, missionId),
  verify: (context, missionId) => runVerifyGate(context, missionId),
};

const ARITY: Readonly<Record<string, number>> = { status: 2, dock: 3, attach: 2, approve: 2, submit: 2, reproduce: 2, fix: 2, verify: 2, push: 2, review: 2, land: 2, recover: 3, "sim-reset": 3, "sim-grade": 3 };

const REVIEW_ROUNDS = 2;

const EXIT_FOR = { accepted: 0, refused: 1, infrastructure: 3, hold: 4, "safe-mode": 5 } as const;

const USAGE = `usage:
  mc dock <station> <mission-id> --brief <file> [--profile <name>] [--pre-launch <always|never|auto-if-low-risk>] [--land <always|never|auto-if-low-risk>] [--workflow <run-id>] [--capcom-thread <thread-id>]
  mc attach <mission-id> [--role <role> --thread <thread-id>] [--workflow <run-id>]
  mc approve <mission-id> --allow <path-or-dir/**> [--allow <path-or-dir/**>]... [--stages <n>]
  mc submit <mission-id> [--check <check> --file <test file> --name <exact test name>]
  mc reproduce <mission-id> --check <check> --file <test file> --name <exact test name>
  mc fix <mission-id>
  mc verify <mission-id>
  mc push <mission-id>
  mc review <mission-id> --verdict <verdict.json outside the Dock> --thread <Reviewer thread id>
  mc land <mission-id> [--go | --auto]
  mc recover <mission-id> <landed|discard|scrub>
  mc sim-reset <sim station> <scenario>
  mc sim-grade <mission-id> <scenario>
  mc status [mission-id] [--json]`;

export async function main(argv: readonly string[], context: Context): Promise<number> {
  try {
    const { positionals, values } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        brief: { type: "string" },
        profile: { type: "string", default: "bug-fix" },
        "pre-launch": { type: "string" },
        land: { type: "string" },
        workflow: { type: "string" },
        "capcom-thread": { type: "string" },
        role: { type: "string" },
        allow: { type: "string", multiple: true },
        stages: { type: "string" },
        verdict: { type: "string" },
        thread: { type: "string" },
        check: { type: "string" },
        file: { type: "string" },
        name: { type: "string" },
        go: { type: "boolean", default: false },
        auto: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    });
    const [command, first, second] = positionals;
    const extra = positionals.slice(ARITY[command ?? ""] ?? positionals.length);
    if (extra.length > 0) {
      const hint = command === "approve" ? ". Each allowed path takes its own --allow." : "";
      throw new Error(`unexpected arguments: ${extra.join(" ")}${hint}\n${USAGE}`);
    }
    switch (command) {
      case "dock":
        if (values.allow !== undefined) {
          throw new Error("dock doesn't take --allow: the allowed files are set by mc approve after the Flight Director approves the pre-launch packet");
        }
        return dock(context, need(first, "station"), need(second, "mission-id"), need(values.brief, "--brief"), values.profile, {
          preLaunch: values["pre-launch"],
          land: values.land,
          workflowRunId: values.workflow,
          capcomThreadId: values["capcom-thread"],
        });
      case "attach":
        return attach(context, need(first, "mission-id"), { role: values.role, threadId: values.thread, workflowRunId: values.workflow });
      case "approve":
        return approve(context, need(first, "mission-id"), values.allow ?? [], values.stages);
      case "submit":
        return await submit(context, need(first, "mission-id"), values);
      case "reproduce":
        return await runReproduce(context, need(first, "mission-id"), {
          check: need(values.check, "--check"),
          file: need(values.file, "--file"),
          name: need(values.name, "--name"),
        });
      case "fix":
        return await runFix(context, need(first, "mission-id"));
      case "verify":
        return await runVerifyGate(context, need(first, "mission-id"));
      case "push":
        return await push(context, need(first, "mission-id"));
      case "review":
        return runReview(context, need(first, "mission-id"), need(values.verdict, "--verdict"), need(values.thread, "--thread"));
      case "land":
        return await runLand(context, need(first, "mission-id"), values.go, values.auto);
      case "sim-reset": {
        const station = readStation(context.catalogDir, need(first, "station"));
        const sha = resetScenario(station, readScenario(context.simKeys, need(second, "scenario")), context.docksRoot);
        context.print(`reset ${station.name} ${station.baseBranch} to scenario ${second} at ${sha}`);
        return 0;
      }
      case "sim-grade": {
        const missionId = need(first, "mission-id");
        if (!MISSION_ID.test(missionId)) {
          throw new Error(`invalid mission id: ${missionId}`);
        }
        const state = existsSync(join(recordsDir(context, missionId), "state.json")) ? readState(context, missionId) : undefined;
        const grade = await gradeMission(
          state === undefined ? undefined : { station: stationOf(context, state), baseSha: state.dock.baseSha, finalGate: finalGate(profileOf(state).gates) },
          readScenario(context.simKeys, need(second, "scenario")),
          missionId,
          recordsDir(context, missionId),
          context.scratchRoot,
          join(context.flightRecordsRoot, "sims"),
        );
        context.print(`Sim ${grade.scenario} for ${missionId}, expecting ${grade.expect}: ${grade.outcome}${grade.sha === undefined ? "" : ` at ${grade.sha}`}${grade.outcome === "no-records" ? ` (no records found for ${missionId})` : ""}`);
        return grade.outcome === "passed" ? 0 : 1;
      }
      case "status":
        return status(context, first, values.json);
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

function dock(
  context: Context,
  stationName: string,
  missionId: string,
  briefFile: string,
  profileName: string,
  options: { readonly preLaunch?: string | undefined; readonly land?: string | undefined; readonly workflowRunId?: string | undefined; readonly capcomThreadId?: string | undefined } = {},
): number {
  const station = readPinnedStation(context.catalogDir, stationName);
  const loaded = readProfile(join(context.missionControl, "profiles"), profileName);
  const profile: Profile = {
    ...loaded,
    holds: {
      ...loaded.holds,
      preLaunch: options.preLaunch === undefined ? loaded.holds.preLaunch : parseHoldPolicy(options.preLaunch, "--pre-launch"),
      land: options.land === undefined ? loaded.holds.land : parseHoldPolicy(options.land, "--land"),
    },
  };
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
  try {
    packKit(created.path, context.roster.crew.harness);
  } catch (error) {
    removeDock(created, context.docksRoot);
    git(created.stationPath, ["branch", "-D", created.branch]);
    throw error;
  }
  const threads: RoleThreads | undefined = options.capcomThreadId ? { capcom: options.capcomThreadId } : undefined;
  const state: MissionState = {
    missionId,
    station: station.name,
    pinnedStation: station,
    profile,
    dock: created,
    ...(options.workflowRunId ? { workflowRunId: options.workflowRunId } : {}),
    ...(threads === undefined ? {} : { threads }),
  };
  writeState(context, state);
  const manifest = kitManifest(context.missionControl, created.path, context.roster.crew.harness, profile.name);
  writeFileSync(join(recordsDir(context, missionId), "kit.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  appendEntry(logPaths(context, missionId), missionId, "docked", {
    baseSha: created.baseSha,
    branch: created.branch,
    crewHarness: context.roster.crew.harness,
    stationDigest: station.digest,
    profile: profile.name,
    profileDigest: profile.digest,
    ...(options.workflowRunId ? { workflowRunId: options.workflowRunId } : {}),
  });
  context.print(`docked ${missionId} at ${created.path} on ${created.branch} from ${created.baseSha}, packed for ${context.roster.crew.harness}`);
  context.print(`flying the ${profile.name} Profile (${profile.digest}): gates ${profile.gates.join(", ")}, retry budget ${profile.retryBudget}`);
  context.print("the Crew's kickoff, to send verbatim as its first message:");
  for (const line of crewKickoff(context.missionControl, created.path, missionId, profile.name)) {
    context.print(line);
  }
  return 0;
}

function attach(
  context: Context,
  missionId: string,
  input: { readonly role?: string | undefined; readonly threadId?: string | undefined; readonly workflowRunId?: string | undefined },
): number {
  const role = input.role?.trim();
  const threadId = input.threadId?.trim();
  const workflowRunId = input.workflowRunId?.trim();
  if ((role === undefined) !== (threadId === undefined)) {
    throw new Error("attach needs both --role and --thread together");
  }
  if ((role === undefined || role === "") && (workflowRunId === undefined || workflowRunId === "")) {
    throw new Error("attach needs --role with --thread, or --workflow");
  }
  const state = readState(context, missionId);
  const threads: RoleThreads | undefined =
    role && threadId ? { ...(state.threads ?? {}), [role]: threadId } : state.threads;
  const next: MissionState = {
    ...state,
    ...(workflowRunId ? { workflowRunId } : {}),
    ...(threads === undefined ? {} : { threads }),
  };
  writeState(context, next);
  appendEntry(logPaths(context, missionId), missionId, "linked", {
    ...(role && threadId ? { role, threadId } : {}),
    ...(workflowRunId ? { workflowRunId } : {}),
  });
  const parts = [role && threadId ? `${role}=${threadId}` : undefined, workflowRunId ? `workflow=${workflowRunId}` : undefined].filter(Boolean);
  context.print(`linked ${missionId}: ${parts.join(", ")}`);
  return 0;
}

function approve(context: Context, missionId: string, allowedFiles: readonly string[], stages: string | undefined): number {
  const state = readState(context, missionId);
  const profile = profileOf(state);
  const station = stationOf(context, state);
  const flightPlan = planOf(state, profile, stages);
  const brief = readFileSync(join(state.dock.path, ".mission", "brief.md"));
  git(station.path, ["fetch", "--quiet", "origin", station.baseBranch]);
  const baseSha = git(state.dock.path, ["merge-base", "HEAD", `origin/${station.baseBranch}`]);
  const lock = approveScope(recordsDir(context, missionId), {
    briefDigest: digestOf(brief),
    baseSha,
    allowedFiles,
    ...(flightPlan === undefined ? {} : { flightPlan }),
  });
  appendEntry(logPaths(context, missionId), missionId, "approved", lock);
  const plan = flightPlan === undefined ? "" : `, Flight Plan of ${flightPlan.stages} Stages in the pre-launch packet ${flightPlan.packetDigest}`;
  context.print(`Scope Lock ${lock.id} for ${missionId}: base ${baseSha}, allowed ${allowedFiles.join(", ")}${plan}`);
  return 0;
}

function planOf(state: MissionState, profile: ProfileSettings, stages: string | undefined): FlightPlan | undefined {
  if (!profile.gates.includes("stage")) {
    if (stages !== undefined) {
      throw new Error(`the ${profile.name} Profile runs no Stage gate, so approve takes no --stages`);
    }
    return undefined;
  }
  if (stages === undefined || !/^[1-9]\d*$/.test(stages)) {
    throw new Error(`the ${profile.name} Profile runs a Stage gate, so approve needs --stages with the number of Stages in the approved Flight Plan`);
  }
  const packet = join(state.dock.path, ".mission", "pre-launch-packet.md");
  if (!existsSync(packet)) {
    throw new Error(`there is no pre-launch packet at ${packet} to bind the Flight Plan to`);
  }
  return { stages: Number(stages), packetDigest: digestOf(readFileSync(packet)) };
}

function digestOf(content: Buffer): string {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

async function submit(context: Context, missionId: string, test: TestArgs): Promise<number> {
  const records = recordsDir(context, missionId);
  const lock = requireScopeLock(records, missionId);
  const state = readState(context, missionId);
  const { gates } = profileOf(state);
  const gate = nextGate(records, lock, gates);
  const head = git(state.dock.path, ["rev-parse", "HEAD"]);
  if (acceptedAttempts(records, gate, lock.id).some((attempt) => attempt.head === head)) {
    throw new Error(`HEAD ${head} already passed the ${GATE_KINDS[gate].title} gate under Scope Lock ${lock.id}; commit new work before submitting again`);
  }
  if (!GATE_KINDS[gate].takesTest && (test.check !== undefined || test.file !== undefined || test.name !== undefined)) {
    const before = gates.slice(0, gates.indexOf(gate)).filter((earlier) => GATE_KINDS[earlier].accepts(lock) > 0).at(-1);
    const accepted = before === undefined ? "" : `Scope Lock ${lock.id} already has an accepted ${GATE_KINDS[before].title}, so `;
    throw new Error(`${accepted}submit runs the ${GATE_KINDS[gate].title} gate and takes no test`);
  }
  return SUBMIT_GATE[gate](context, missionId, test);
}

async function runReproduce(context: Context, missionId: string, target: TestTarget): Promise<number> {
  const state = readState(context, missionId);
  const profile = requireGate(state, "reproduce");
  const station = stationOf(context, state);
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
    budget: profile,
  });
  appendEntry(logPaths(context, missionId), missionId, "reproduce", { verdict: attempt.verdict, head: attempt.head, reasons: attempt.reasons });
  printAttempt(context, "Reproduce", attempt, lock.id);
  return EXIT_FOR[attempt.verdict];
}

async function runStage(context: Context, missionId: string): Promise<number> {
  const state = readState(context, missionId);
  const profile = requireGate(state, "stage");
  const station = stationOf(context, state);
  const lock = requireScopeLock(recordsDir(context, missionId), missionId);
  const attempt = await stage({
    missionId,
    lock,
    recordsDir: recordsDir(context, missionId),
    station,
    dockPath: state.dock.path,
    env: checkEnvironment(context.env, station.env),
    scratchRoot: context.scratchRoot,
    budget: profile,
  });
  appendEntry(logPaths(context, missionId), missionId, "stage", { verdict: attempt.verdict, head: attempt.head, reasons: attempt.reasons, ...(attempt.record === undefined ? {} : { stage: attempt.record.stage, stages: attempt.record.stages }) });
  printAttempt(context, attempt.record === undefined ? "Stage" : `Stage ${attempt.record.stage} of ${attempt.record.stages}`, attempt, lock.id);
  return EXIT_FOR[attempt.verdict];
}

async function runFix(context: Context, missionId: string): Promise<number> {
  const state = readState(context, missionId);
  const profile = requireGate(state, "fix");
  const station = stationOf(context, state);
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
    budget: profile,
  });
  appendEntry(logPaths(context, missionId), missionId, "fix", { verdict: attempt.verdict, head: attempt.head, reasons: attempt.reasons });
  printAttempt(context, "Fix", attempt, lock.id);
  return EXIT_FOR[attempt.verdict];
}

async function runVerifyGate(context: Context, missionId: string): Promise<number> {
  const state = readState(context, missionId);
  const profile = requireGate(state, "verify");
  const station = stationOf(context, state);
  const lock = requireScopeLock(recordsDir(context, missionId), missionId);
  const attempt = await verifyGate({
    missionId,
    lock,
    recordsDir: recordsDir(context, missionId),
    evidenceRoot: context.flightRecordsRoot,
    station,
    dockPath: state.dock.path,
    env: checkEnvironment(context.env, station.env),
    scratchRoot: context.scratchRoot,
    budget: profile,
  });
  appendEntry(logPaths(context, missionId), missionId, "verify", { verdict: attempt.verdict, head: attempt.head, reasons: attempt.reasons });
  printAttempt(context, "Verify", attempt, lock.id);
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
  const station = stationOf(context, state);
  const lock = requireScopeLock(recordsDir(context, missionId), missionId);
  const head = git(state.dock.path, ["rev-parse", "HEAD"]);
  const gate = finalGate(profileOf(state).gates);
  if (verifiedAt(recordsDir(context, missionId), gate, lock.id, head) === undefined) {
    throw new Error(`HEAD ${head} has no accepted ${GATE_KINDS[gate].title} under Scope Lock ${lock.id}; run mc ${gate}`);
  }
  const goal = /^Goal:[ \t]*(\S.*)$/m.exec(readFileSync(join(state.dock.path, ".mission", "brief.md"), "utf8"))?.[1]?.trim();
  if (goal === undefined) {
    throw new Error("the Brief has no Goal line to title the pull request");
  }
  git(state.dock.path, ["push", "--quiet", "--set-upstream", "origin", state.dock.branch]);
  if (state.pullRequest === undefined) {
    const pullRequest = await context.forge(station).openPullRequest(state.dock.branch, station.baseBranch, goal, `Mission ${missionId}`);
    writeState(context, { ...state, pullRequest });
    appendEntry(logPaths(context, missionId), missionId, "pushed", { pullRequest });
    context.print(`pushed ${state.dock.branch} and opened PR #${pullRequest}`);
  } else {
    appendEntry(logPaths(context, missionId), missionId, "pushed", { pullRequest: state.pullRequest });
    context.print(`pushed ${state.dock.branch} to PR #${state.pullRequest}`);
  }
  return 0;
}

function runReview(context: Context, missionId: string, verdictFile: string, threadId: string): number {
  const state = readState(context, missionId);
  const profile = profileOf(state);
  if (profile.review === "none") {
    throw new Error(`mission ${missionId} flies the ${profile.name} Profile, which requires no Independent Review`);
  }
  const records = recordsDir(context, missionId);
  const lock = requireScopeLock(records, missionId);
  const { crew, reviewer } = context.roster;
  if (reviewer.provider === crew.provider) {
    throw new Error(`the Crew Roster gives the Reviewer the Crew's provider, ${crew.provider}; Independent Review needs a different one`);
  }
  if (threadId.trim() === "") {
    throw new Error("--thread needs the Reviewer's thread id");
  }
  const source = realpathSync(resolve(verdictFile));
  const fromDock = relative(realpathSync(state.dock.path), source);
  if (!fromDock.startsWith("..") && !isAbsolute(fromDock)) {
    throw new Error(`the verdict file is inside the Dock, where the Crew can write; save the Reviewer's verdict outside it`);
  }
  const head = git(state.dock.path, ["rev-parse", "HEAD"]);
  const gate = finalGate(profile.gates);
  if (verifiedAt(records, gate, lock.id, head) === undefined) {
    throw new Error(`HEAD ${head} has no accepted ${GATE_KINDS[gate].title} under Scope Lock ${lock.id}; the Reviewer reviews only what passed mc ${gate}`);
  }
  const verdict = parseVerdict(readFileSync(source, "utf8"));
  if (verdict.sha !== head) {
    throw new Error(`the verdict covers ${verdict.sha}, not HEAD ${head}`);
  }
  const earlierRounds = storedReviews(records).filter((stored) => stored.verdict === "request-changes").length;
  const stored = recordReview(records, {
    ...verdict,
    missionId,
    scopeLockId: lock.id,
    briefDigest: lock.briefDigest,
    threadId,
    crewProvider: crew.provider,
    reviewerProvider: reviewer.provider,
  });
  writeState(context, { ...state, threads: { ...(state.threads ?? {}), reviewer: threadId } });
  appendEntry(logPaths(context, missionId), missionId, "reviewed", { sha: head, verdict: verdict.verdict, blocking: verdict.blocking.length, threadId });
  for (const finding of verdict.blocking) {
    context.print(`  - blocking: ${finding.summary}${finding.file === undefined ? "" : ` (${finding.file})`}`);
  }
  context.print(`Review ${verdict.verdict} at ${head} under Scope Lock ${lock.id}, from Reviewer thread ${threadId}; stored at ${stored.path}`);
  if (verdict.verdict === "approve") {
    return EXIT_FOR.accepted;
  }
  if (earlierRounds + 1 >= REVIEW_ROUNDS) {
    context.print(`that is review round ${earlierRounds + 1} of ${REVIEW_ROUNDS} with blocking findings; the disagreement goes to the Flight Director`);
    return EXIT_FOR.hold;
  }
  return EXIT_FOR.refused;
}

async function runLand(context: Context, missionId: string, go: boolean, auto = false): Promise<number> {
  const state = readState(context, missionId);
  const station = stationOf(context, state);
  const records = recordsDir(context, missionId);
  const lock = requireScopeLock(records, missionId);
  if (state.pullRequest === undefined) {
    throw new Error(`mission ${missionId} has no pull request; run mc push first`);
  }
  const landed = readLandRecord(records);
  if (landed !== undefined) {
    throw new Error(`mission ${missionId} already landed as ${landed.mergedSha}`);
  }
  const profile = profileOf(state);
  const gate = finalGate(profile.gates);
  const forge = context.forge(station);
  const pullRequest = await forge.readPullRequest(state.pullRequest);
  if (pullRequest.state === "merged") {
    const fixed = verifiedAt(records, gate, lock.id, pullRequest.headSha);
    if (fixed === undefined) {
      const reason = `PR #${state.pullRequest} was merged outside the runner at ${pullRequest.headSha}, which has no accepted ${GATE_KINDS[gate].title} under Scope Lock ${lock.id}`;
      appendEntry(logPaths(context, missionId), missionId, "land-hold", { reason });
      context.print(`hold: ${reason}; the Flight Director decides what follows`);
      return EXIT_FOR.hold;
    }
    return recordLanded(context, state, {
      pullRequest: state.pullRequest,
      headSha: pullRequest.headSha,
      mergedSha: pullRequest.mergedSha,
      evidencePath: fixed.evidencePath,
      mergedBy: "outside",
    });
  }
  if (pullRequest.state === "closed") {
    throw new Error(`PR #${state.pullRequest} was closed without a merge`);
  }
  const headSha = git(state.dock.path, ["rev-parse", "HEAD"]);
  const reviews = storedReviews(records);
  let flightDirectorGo = go;
  if (!go && auto) {
    const stats = diffStats(state.dock.path, lock.baseSha, headSha);
    const attempts = budgetWindow(gateAttempts(records), profile);
    const cleanChecks =
      verifiedAt(records, gate, lock.id, headSha) !== undefined &&
      failedAttempts(attempts).length === 0 &&
      attempts.every((attempt) => attempt.flakes.length === 0);
    const latestReview = reviews.filter((stored) => stored.sha === headSha && stored.scopeLockId === lock.id && stored.briefDigest === lock.briefDigest).at(-1);
    const cleanReview =
      profile.review === "none" ||
      (latestReview !== undefined && latestReview.verdict === "approve" && latestReview.blocking.length === 0 && reviews.every((stored) => stored.verdict === "approve"));
    const decision = decideHold(profile.holds.land, {
      ...stats,
      protectedPaths: station.protectedPaths ?? [],
      limits: profile.holds.lowRisk,
      cleanChecks,
      cleanReview,
    });
    if (decision.hold) {
      const reason = `land hold triggered: ${decision.reasons.join("; ")}`;
      appendEntry(logPaths(context, missionId), missionId, "land-hold", { reason, reasons: decision.reasons });
      context.print(`hold: ${reason}`);
      return EXIT_FOR.hold;
    }
    flightDirectorGo = true;
  }
  const facts = gatherLandFacts({
    stationPath: station.path,
    baseBranch: station.baseBranch,
    headSha,
    missionId,
    scopeLockId: lock.id,
    briefDigest: lock.briefDigest,
    fix: verifiedAt(records, gate, lock.id, headSha),
    reviews,
    reviewRequired: profile.review !== "none",
    allowedFiles: lock.allowedFiles,
    flightDirectorGo,
    finalGate: gate,
  });
  const result = await land(facts, state.pullRequest, forge);
  if (result.landed) {
    return recordLanded(context, state, {
      pullRequest: state.pullRequest,
      headSha,
      mergedSha: result.mergedSha,
      evidencePath: result.evidencePath,
      mergedBy: "runner",
    });
  }
  appendEntry(logPaths(context, missionId), missionId, "land-refused", result);
  context.print("land refused:");
  for (const reason of result.reasons) {
    context.print(`  - ${reason}`);
  }
  return 1;
}

function recordLanded(context: Context, state: MissionState, record: LandRecord): number {
  writeLandRecord(recordsDir(context, state.missionId), record);
  appendEntry(logPaths(context, state.missionId), state.missionId, "landed", record);
  const by = record.mergedBy === "runner" ? "" : ", merged outside the runner";
  context.print(`landed PR #${record.pullRequest} as ${record.mergedSha}${by}`);
  return 0;
}

async function runRecover(context: Context, missionId: string, exit: Exit): Promise<number> {
  const state = readState(context, missionId);
  const station = stationOf(context, state);
  const { archive, backup } = await recover({
    dock: state.dock,
    docksRoot: context.docksRoot,
    flightRecordsRoot: context.flightRecordsRoot,
    log: logPaths(context, missionId),
    exit,
    forge: context.forge(station),
    ...(state.pullRequest === undefined ? {} : { pullRequest: state.pullRequest }),
  });
  context.print(`recovered ${missionId} (${exit}); records archived at ${archive}`);
  if (backup !== undefined) {
    context.print(backup);
  }
  return 0;
}

function recordsDir(context: Context, missionId: string): string {
  return join(context.flightRecordsRoot, missionId);
}

function logPaths(context: Context, missionId: string): LogPaths {
  const directory = recordsDir(context, missionId);
  return {
    log: join(directory, "mission.log"),
    anchor: join(directory, "mission.anchor"),
    lock: join(directory, "mission.log.lock"),
  };
}

export function collectStatuses(context: Context, missionId?: string): MissionStatus[] {
  const ids = missionId !== undefined
    ? [missionId]
    : existsSync(context.flightRecordsRoot)
      ? readdirSync(context.flightRecordsRoot).filter((name) => existsSync(join(context.flightRecordsRoot, name, "state.json"))).sort()
      : [];
  const all: MissionStatus[] = ids.map((id) => {
    try {
      const state = readState(context, id);
      const docked = existsSync(state.dock.path);
      const packetReady = docked && existsSync(join(state.dock.path, ".mission", "pre-launch-packet.md"));
      let head: string | undefined;
      try {
        head = docked ? git(state.dock.path, ["rev-parse", "HEAD"]) : undefined;
      } catch {
        head = undefined;
      }
      return missionStatus({
        missionId: id,
        station: state.station,
        sim: state.pinnedStation?.sim === true,
        recordsDir: recordsDir(context, id),
        head,
        docked,
        packetReady,
        pullRequest: state.pullRequest,
        workflowRunId: state.workflowRunId,
        threads: state.threads,
        profile: profileOf(state),
        reviewLimit: REVIEW_ROUNDS,
      });
    } catch (error) {
      if (missionId !== undefined) throw error;
      return unreadableStatus(id, (error as Error).message, UNPINNED_PROFILE, REVIEW_ROUNDS);
    }
  });
  const order = (s: MissionStatus) => (s.needsYou ? 0 : s.stage === "landed" || s.stage === "recovered" ? 2 : 1);
  return all.sort((a, b) => order(a) - order(b) || a.missionId.localeCompare(b.missionId));
}

export function readMissionLog(context: Context, missionId: string): LogEntry[] {
  const state = readState(context, missionId);
  const paths = logPaths(context, missionId);
  if (existsSync(paths.log)) {
    return readLog(paths);
  }
  const legacyDock = join(state.dock.path, ".mission", "mission.log");
  const legacyArchive = join(recordsDir(context, missionId), "mission", "mission.log");
  return readLog({ ...paths, log: existsSync(legacyDock) ? legacyDock : legacyArchive });
}

function status(context: Context, missionId: string | undefined, json: boolean): number {
  const all = collectStatuses(context, missionId);
  if (json) {
    context.print(JSON.stringify(missionId === undefined ? all : all[0], null, 2));
    return 0;
  }
  const mark = { passed: "●", current: "◐", refused: "✕", hold: "!", pending: "○" } as const;
  for (const s of all) {
    const pips = Object.values(s.pips).map((p) => mark[p]).join("");
    context.print(`${s.needsYou ? "»" : " "} ${s.stage.padEnd(17)} ${pips}  ${s.missionId}  (${s.station})  ${s.detail}`);
  }
  if (all.length === 0) {
    context.print("no missions in Flight Records");
  }
  return 0;
}

function readState(context: Context, missionId: string): MissionState {
  return JSON.parse(readFileSync(join(recordsDir(context, missionId), "state.json"), "utf8")) as MissionState;
}

function stationOf(context: Context, state: MissionState): Station {
  return state.pinnedStation ?? readStation(context.catalogDir, state.station);
}

function profileOf(state: MissionState): ProfileSettings {
  return normalizeProfile(state.profile);
}

function requireGate(state: MissionState, gate: GateKind): ProfileSettings {
  const profile = profileOf(state);
  if (!profile.gates.includes(gate)) {
    throw new Error(`mission ${state.missionId} flies the ${profile.name} Profile, which runs no ${GATE_KINDS[gate].title} gate`);
  }
  return profile;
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
