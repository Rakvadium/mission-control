import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProfileSettings } from "./catalog.ts";
import { acceptedStages, budgetWindow, failedAttempts, finalGate, GATE_KINDS, gateAttempts, gateDone, type GateKind, plannedStages, safeModeReason, type Verdict, verifiedAt } from "./gate.ts";
import type { KitManifest } from "./kit.ts";
import { readLandRecord } from "./land.ts";
import type { HoldSettings, ReviewPolicy } from "./policy.ts";
import { storedReviews } from "./review.ts";
import { currentScopeLock, type ScopeLock } from "./scope-lock.ts";

export type Stage = "planning" | "awaiting-approval" | GateKind | "push" | "review" | "awaiting-go" | "hold" | "safe-mode" | "landed" | "recovered" | "unreadable";

export type Pip = "passed" | "current" | "refused" | "hold" | "pending";

export type RoleThreads = Readonly<Record<string, string>>;

export type MissionStatus = {
  readonly missionId: string;
  readonly station: string;
  readonly profile: string;
  readonly gates: readonly { readonly kind: GateKind; readonly title: string }[];
  readonly review: ReviewPolicy;
  readonly holds: HoldSettings;
  readonly stage: Stage;
  readonly needsYou: boolean;
  readonly detail: string;
  readonly head: string | undefined;
  readonly scopeLockId: number | undefined;
  readonly pullRequest: number | undefined;
  readonly workflowRunId: string | undefined;
  readonly threads: RoleThreads;
  readonly pips: Readonly<Partial<Record<GateKind, Pip>>> & { readonly review?: Pip; readonly go: Pip };
  readonly budget: { readonly charged: number; readonly retryBudget: number; readonly attempts: number; readonly ceiling: number; readonly reviewRounds: number; readonly reviewLimit: number };
  readonly lastAttempt: { readonly gate: string; readonly verdict: Verdict; readonly at: string; readonly reasons: readonly string[] } | undefined;
  readonly landed: { readonly mergedSha: string; readonly mergedBy: string } | undefined;
  readonly kit: KitManifest | undefined;
};

export type StatusInput = {
  readonly missionId: string;
  readonly station: string;
  readonly sim?: boolean | undefined;
  readonly recordsDir: string;
  readonly head: string | undefined;
  readonly docked: boolean;
  readonly packetReady: boolean;
  readonly pullRequest: number | undefined;
  readonly workflowRunId?: string | undefined;
  readonly threads?: RoleThreads | undefined;
  readonly profile: ProfileSettings;
  readonly reviewLimit: number;
};

const NEEDS_YOU: readonly Stage[] = ["awaiting-approval", "hold", "safe-mode", "awaiting-go", "unreadable"];

function gatesOf(profile: ProfileSettings): MissionStatus["gates"] {
  return profile.gates.map((kind) => ({ kind, title: GATE_KINDS[kind].title }));
}

export function unreadableStatus(missionId: string, problem: string, profile: ProfileSettings, reviewLimit: number): MissionStatus {
  const { retryBudget } = profile;
  return {
    missionId,
    station: "",
    profile: profile.name,
    gates: gatesOf(profile),
    review: profile.review,
    holds: profile.holds,
    stage: "unreadable",
    needsYou: true,
    detail: `its records can't be read: ${problem}`,
    head: undefined,
    scopeLockId: undefined,
    pullRequest: undefined,
    workflowRunId: undefined,
    threads: {},
    pips: {
      ...Object.fromEntries(profile.gates.map((gate) => [gate, "pending" as const])),
      ...(profile.review === "none" ? {} : { review: "pending" as const }),
      go: "pending",
    },
    budget: { charged: 0, retryBudget, attempts: 0, ceiling: retryBudget * 3, reviewRounds: 0, reviewLimit },
    lastAttempt: undefined,
    landed: undefined,
    kit: undefined,
  };
}

export function missionStatus(input: StatusInput): MissionStatus {
  const { recordsDir, profile } = input;
  const final = finalGate(profile.gates);
  const lock = currentScopeLock(recordsDir);
  const attempts = gateAttempts(recordsDir);
  const lastVerified = attempts.filter((a) => a.gate === final && a.verdict === "accepted" && a.scopeLockId === lock?.id).at(-1);
  const head = input.head ?? readLandRecord(recordsDir)?.headSha ?? lastVerified?.head;
  const last = attempts.at(-1);
  const lastHere = lock !== undefined && last?.scopeLockId === lock.id ? last : undefined;
  const land = readLandRecord(recordsDir);
  const recovered = existsSync(join(recordsDir, "mission", "mission-report.md")) || (!input.docked && existsSync(join(recordsDir, "mission")));
  const passed = (gate: GateKind): boolean =>
    lock !== undefined && (gate === final ? head !== undefined && verifiedAt(recordsDir, gate, lock.id, head) !== undefined : gateDone(recordsDir, gate, lock));
  const cleared = new Set(profile.gates.filter((_, index) => profile.gates.slice(0, index + 1).every(passed)));
  const open = profile.gates.find((gate) => !cleared.has(gate));
  const allReviews = storedReviews(recordsDir);
  const review = lock === undefined ? undefined : allReviews.filter((r) => r.scopeLockId === lock.id && r.sha === head).at(-1);
  const reviewRounds = allReviews.filter((r) => r.verdict === "request-changes").length;
  const progress = (gate: GateKind, current: ScopeLock): string =>
    gate === "stage" ? `: Stage ${acceptedStages(recordsDir, current.id).length + 1} of ${plannedStages(current)} next` : "";
  const safe = safeModeReason(recordsDir, profile);
  const window = budgetWindow(attempts, profile);

  const reviewRequired = profile.review !== "none";
  const [stage, detail]: [Stage, string] =
    land !== undefined ? [recovered ? "recovered" : "landed", `landed as ${land.mergedSha.slice(0, 7)}`]
    : recovered ? ["recovered", "recovered without a Land record"]
    : lock === undefined ? (input.packetReady ? ["awaiting-approval", "pre-launch packet waits for your approval"] : ["planning", "Crew is exploring and writing the pre-launch packet"])
    : last?.verdict === "safe-mode" || safe !== undefined ? ["safe-mode", safe ?? last?.reasons[0] ?? "budgets spent"]
    : lastHere?.verdict === "hold" ? ["hold", lastHere.reasons[0] ?? "the runner is holding for you"]
    : open !== undefined ? [open, `${lastHere?.gate === open ? `last ${GATE_KINDS[open].title} ${lastHere.verdict}` : GATE_KINDS[open].waiting}${progress(open, lock)}`]
    : input.pullRequest === undefined ? ["push", input.sim ? `${GATE_KINDS[final].title} accepted; recovering Sim` : `${GATE_KINDS[final].title} accepted; push opens the PR`]
    : !reviewRequired ? ["awaiting-go", "verified; waiting for Go"]
    : review === undefined ? ["review", "waiting for the Reviewer's verdict"]
    : review.verdict === "request-changes" ? (reviewRounds >= input.reviewLimit ? ["hold", `review round ${reviewRounds} still requests changes`] : [final, `review requested changes: ${review.blocking[0]?.summary ?? "see the stored review"}`])
    : ["awaiting-go", "approved; waiting for your Go"];

  const problem = (gate: string): Pip | undefined =>
    lastHere?.gate !== gate ? undefined : lastHere.verdict === "refused" ? "refused" : lastHere.verdict === "hold" || lastHere.verdict === "safe-mode" ? "hold" : undefined;
  const pip = (done: boolean, current: boolean, trouble?: Pip): Pip => (done ? "passed" : trouble ?? (current ? "current" : "pending"));
  const pips = {
    ...Object.fromEntries(profile.gates.map((gate) => [gate, pip(cleared.has(gate) || land !== undefined, stage === gate && (gate !== final || review === undefined), cleared.has(gate) ? undefined : problem(gate))])),
    ...(reviewRequired ? { review: pip(review?.verdict === "approve" || land !== undefined, stage === "review", review?.verdict === "request-changes" ? (reviewRounds >= input.reviewLimit ? "hold" : "refused") : undefined) } : {}),
    go: pip(land !== undefined, false, stage === "awaiting-go" ? "hold" : undefined),
  };
  const kitPath = join(recordsDir, "kit.json");
  return {
    missionId: input.missionId,
    station: input.station,
    profile: profile.name,
    gates: gatesOf(profile),
    review: profile.review,
    holds: profile.holds,
    stage,
    needsYou: NEEDS_YOU.includes(stage),
    detail,
    head,
    scopeLockId: lock?.id,
    pullRequest: input.pullRequest,
    workflowRunId: input.workflowRunId,
    threads: input.threads ?? {},
    pips,
    budget: {
      charged: window.filter((a) => a.charged).length,
      retryBudget: profile.retryBudget,
      attempts: failedAttempts(window).length,
      ceiling: profile.retryBudget * 3,
      reviewRounds,
      reviewLimit: input.reviewLimit,
    },
    lastAttempt: last === undefined ? undefined : { gate: last.gate, verdict: last.verdict, at: last.at, reasons: last.reasons },
    landed: land === undefined ? undefined : { mergedSha: land.mergedSha, mergedBy: land.mergedBy },
    kit: existsSync(kitPath) ? (JSON.parse(readFileSync(kitPath, "utf8")) as KitManifest) : undefined,
  };
}
