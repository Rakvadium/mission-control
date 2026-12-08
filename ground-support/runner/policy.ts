import { git } from "./git.ts";
import { matchesAny } from "./glob.ts";

export type HoldPolicy = "always" | "never" | "auto-if-low-risk";

export type ReviewPolicy = "none" | "single" | "panel";

export type BlastRadiusLimits = {
  readonly maxFiles: number;
  readonly maxLines: number;
};

export type HoldSettings = {
  readonly preLaunch: HoldPolicy;
  readonly land: HoldPolicy;
  readonly lowRisk: BlastRadiusLimits;
};

export type BlastRadiusFacts = {
  readonly changedPaths: readonly string[];
  readonly changedLines: number;
  readonly hasBinary: boolean;
  readonly protectedPaths: readonly string[];
  readonly limits: BlastRadiusLimits;
  readonly cleanChecks: boolean;
  readonly cleanReview: boolean;
};

export type HoldDecision =
  | { readonly hold: false; readonly reason: string }
  | { readonly hold: true; readonly reasons: readonly string[] };

export type DiffStats = {
  readonly changedPaths: readonly string[];
  readonly changedLines: number;
  readonly hasBinary: boolean;
};

export const HOLD_POLICIES: readonly HoldPolicy[] = ["always", "never", "auto-if-low-risk"];

export const REVIEW_POLICIES: readonly ReviewPolicy[] = ["none", "single", "panel"];

export const DEFAULT_LOW_RISK: BlastRadiusLimits = { maxFiles: 3, maxLines: 40 };

export const DEFAULT_HOLDS: HoldSettings = { preLaunch: "always", land: "always", lowRisk: DEFAULT_LOW_RISK };

export function isHoldPolicy(value: unknown): value is HoldPolicy {
  return typeof value === "string" && HOLD_POLICIES.includes(value as HoldPolicy);
}

export function isReviewPolicy(value: unknown): value is ReviewPolicy {
  return typeof value === "string" && REVIEW_POLICIES.includes(value as ReviewPolicy);
}

export function parseHoldPolicy(value: unknown, label: string): HoldPolicy {
  if (!isHoldPolicy(value)) {
    throw new Error(`${label} must be one of ${HOLD_POLICIES.join(", ")}`);
  }
  return value;
}

export function decideHold(policy: HoldPolicy, facts: BlastRadiusFacts): HoldDecision {
  if (policy === "always") {
    return { hold: true, reasons: ["hold policy requires Flight Director approval"] };
  }
  if (policy === "never") {
    return { hold: false, reason: "hold policy auto-proceeds" };
  }
  const reasons: string[] = [];
  if (facts.changedPaths.length > facts.limits.maxFiles) {
    reasons.push(`changed ${facts.changedPaths.length} files (limit ${facts.limits.maxFiles})`);
  }
  if (facts.hasBinary) {
    reasons.push("changed binary file(s)");
  }
  if (facts.changedLines > facts.limits.maxLines) {
    reasons.push(`changed ${facts.changedLines} lines (limit ${facts.limits.maxLines})`);
  }
  const touched = facts.changedPaths.filter((path) => matchesAny(path, facts.protectedPaths));
  if (touched.length > 0) {
    reasons.push(`touched protected path(s): ${touched.join(", ")}`);
  }
  if (!facts.cleanChecks) {
    reasons.push("checks did not pass cleanly without retries or flakes");
  }
  if (!facts.cleanReview) {
    reasons.push("review did not approve cleanly");
  }
  return reasons.length > 0 ? { hold: true, reasons } : { hold: false, reason: "within low-risk blast radius" };
}

export function parseNumstat(raw: string): DiffStats {
  const changedPaths: string[] = [];
  let changedLines = 0;
  let hasBinary = false;
  for (const record of raw.split("\0").filter(Boolean)) {
    const first = record.indexOf("\t");
    const second = first === -1 ? -1 : record.indexOf("\t", first + 1);
    if (first === -1 || second === -1) {
      continue;
    }
    const added = record.slice(0, first);
    const deleted = record.slice(first + 1, second);
    const path = record.slice(second + 1);
    changedPaths.push(path);
    if (added === "-" || deleted === "-") {
      hasBinary = true;
    } else {
      changedLines += Number(added) + Number(deleted);
    }
  }
  return { changedPaths, changedLines, hasBinary };
}

export function diffStats(repoPath: string, baseSha: string, headSha: string): DiffStats {
  return parseNumstat(git(repoPath, ["diff", "--numstat", "-z", "--no-renames", baseSha, headSha]));
}
