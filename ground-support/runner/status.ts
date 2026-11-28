import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { acceptedFix, acceptedReproduce, gateAttempts, safeModeReason, type Verdict } from "./gate.ts";
import type { KitManifest } from "./kit.ts";
import { readLandRecord } from "./land.ts";
import { storedReviews } from "./review.ts";
import { currentScopeLock } from "./scope-lock.ts";

export type Stage = "awaiting-approval" | "reproduce" | "fix" | "push" | "review" | "awaiting-go" | "hold" | "safe-mode" | "landed" | "recovered" | "unreadable";

export type Pip = "passed" | "current" | "refused" | "hold" | "pending";

export type MissionStatus = {
  readonly missionId: string;
  readonly station: string;
  readonly stage: Stage;
  readonly needsYou: boolean;
  readonly detail: string;
  readonly head: string | undefined;
  readonly scopeLockId: number | undefined;
  readonly pullRequest: number | undefined;
  readonly pips: { readonly reproduce: Pip; readonly fix: Pip; readonly review: Pip; readonly go: Pip };
  readonly budget: { readonly charged: number; readonly retryBudget: number; readonly attempts: number; readonly ceiling: number; readonly reviewRounds: number; readonly reviewLimit: number };
  readonly lastAttempt: { readonly gate: string; readonly verdict: Verdict; readonly at: string; readonly reasons: readonly string[] } | undefined;
  readonly landed: { readonly mergedSha: string; readonly mergedBy: string } | undefined;
  readonly kit: KitManifest | undefined;
};

export type StatusInput = {
  readonly missionId: string;
  readonly station: string;
  readonly recordsDir: string;
  readonly head: string | undefined;
  readonly docked: boolean;
  readonly pullRequest: number | undefined;
  readonly retryBudget: number;
  readonly reviewLimit: number;
};

const NEEDS_YOU: readonly Stage[] = ["awaiting-approval", "hold", "safe-mode", "awaiting-go", "unreadable"];

export function unreadableStatus(missionId: string, problem: string, retryBudget: number, reviewLimit: number): MissionStatus {
  return {
    missionId,
    station: "",
    stage: "unreadable",
    needsYou: true,
    detail: `its records can't be read: ${problem}`,
    head: undefined,
    scopeLockId: undefined,
    pullRequest: undefined,
    pips: { reproduce: "pending", fix: "pending", review: "pending", go: "pending" },
    budget: { charged: 0, retryBudget, attempts: 0, ceiling: retryBudget * 3, reviewRounds: 0, reviewLimit },
    lastAttempt: undefined,
    landed: undefined,
    kit: undefined,
  };
}

export function missionStatus(input: StatusInput): MissionStatus {
  const { recordsDir } = input;
  const lock = currentScopeLock(recordsDir);
  const attempts = gateAttempts(recordsDir);
  const lastFixed = attempts.filter((a) => a.gate === "fix" && a.verdict === "accepted" && a.scopeLockId === lock?.id).at(-1);
  const head = input.head ?? readLandRecord(recordsDir)?.headSha ?? lastFixed?.head;
  const last = attempts.at(-1);
  const lastHere = lock !== undefined && last?.scopeLockId === lock.id ? last : undefined;
  const land = readLandRecord(recordsDir);
  const recovered = !input.docked && existsSync(join(recordsDir, "mission"));
  const reproduced = lock === undefined ? undefined : acceptedReproduce(recordsDir, lock.id);
  const fixed = lock === undefined || head === undefined ? undefined : acceptedFix(recordsDir, lock.id, head);
  const allReviews = storedReviews(recordsDir);
  const review = lock === undefined ? undefined : allReviews.filter((r) => r.scopeLockId === lock.id && r.sha === head).at(-1);
  const reviewRounds = allReviews.filter((r) => r.verdict === "request-changes").length;
  const safe = safeModeReason(recordsDir, input.retryBudget);

  const [stage, detail]: [Stage, string] =
    land !== undefined ? [recovered ? "recovered" : "landed", `landed as ${land.mergedSha.slice(0, 7)}`]
    : recovered ? ["recovered", "recovered without a Land record"]
    : lock === undefined ? ["awaiting-approval", "pre-launch packet waits for your approval"]
    : last?.verdict === "safe-mode" || safe !== undefined ? ["safe-mode", safe ?? last?.reasons[0] ?? "budgets spent"]
    : lastHere?.verdict === "hold" ? ["hold", lastHere.reasons[0] ?? "the runner is holding for you"]
    : reproduced === undefined ? ["reproduce", lastHere?.gate === "reproduce" ? `last Reproduce ${lastHere.verdict}` : "the Crew is writing the failing test"]
    : fixed === undefined ? ["fix", lastHere?.gate === "fix" ? `last Fix ${lastHere.verdict}` : "the Crew is writing the fix"]
    : input.pullRequest === undefined ? ["push", "Fix accepted; push opens the PR"]
    : review === undefined ? ["review", "waiting for the Reviewer's verdict"]
    : review.verdict === "request-changes" ? (reviewRounds >= input.reviewLimit ? ["hold", `review round ${reviewRounds} still requests changes`] : ["fix", `review requested changes: ${review.blocking[0]?.summary ?? "see the stored review"}`])
    : ["awaiting-go", "approved; waiting for your Go"];

  const problem = (gate: string): Pip | undefined =>
    lastHere?.gate !== gate ? undefined : lastHere.verdict === "refused" ? "refused" : lastHere.verdict === "hold" || lastHere.verdict === "safe-mode" ? "hold" : undefined;
  const pip = (done: boolean, current: boolean, trouble?: Pip): Pip => (done ? "passed" : trouble ?? (current ? "current" : "pending"));
  const pips = {
    reproduce: pip(reproduced !== undefined || land !== undefined, stage === "reproduce", reproduced === undefined ? problem("reproduce") : undefined),
    fix: pip(fixed !== undefined || land !== undefined, stage === "fix" && review === undefined, fixed === undefined ? problem("fix") : undefined),
    review: pip(review?.verdict === "approve" || land !== undefined, stage === "review", review?.verdict === "request-changes" ? (reviewRounds >= input.reviewLimit ? "hold" : "refused") : undefined),
    go: pip(land !== undefined, false, stage === "awaiting-go" ? "hold" : undefined),
  };
  const kitPath = join(recordsDir, "kit.json");
  return {
    missionId: input.missionId,
    station: input.station,
    stage,
    needsYou: NEEDS_YOU.includes(stage),
    detail,
    head,
    scopeLockId: lock?.id,
    pullRequest: input.pullRequest,
    pips,
    budget: {
      charged: attempts.filter((a) => a.charged).length,
      retryBudget: input.retryBudget,
      attempts: attempts.filter((a) => a.verdict !== "safe-mode").length,
      ceiling: input.retryBudget * 3,
      reviewRounds,
      reviewLimit: input.reviewLimit,
    },
    lastAttempt: last === undefined ? undefined : { gate: last.gate, verdict: last.verdict, at: last.at, reasons: last.reasons },
    landed: land === undefined ? undefined : { mergedSha: land.mergedSha, mergedBy: land.mergedBy },
    kit: existsSync(kitPath) ? (JSON.parse(readFileSync(kitPath, "utf8")) as KitManifest) : undefined,
  };
}
