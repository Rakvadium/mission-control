import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "./git.ts";
import type { Forge } from "./forge.ts";
import type { Evidence } from "./verify.ts";

export type Finding = { readonly summary: string; readonly file?: string };

export type ReviewVerdict = {
  readonly sha: string;
  readonly blocking: readonly Finding[];
  readonly nonBlocking: readonly Finding[];
};

export type StoredEvidence = { readonly path: string; readonly record: Evidence };

export type LandFacts = {
  readonly missionId: string;
  readonly scopeLockId: number;
  readonly briefDigest: string;
  readonly headSha: string;
  readonly baseSha: string;
  readonly mergeBase: string;
  readonly evidence: readonly StoredEvidence[];
  readonly review: ReviewVerdict | undefined;
  readonly changedPaths: readonly string[];
  readonly allowedFiles: readonly string[];
  readonly flightDirectorGo: boolean;
};

export type LandDecision =
  | { readonly go: true; readonly evidencePath: string }
  | { readonly go: false; readonly reasons: readonly string[] };

export type LandResult =
  | { readonly landed: true; readonly mergedSha: string; readonly evidencePath: string }
  | { readonly landed: false; readonly reasons: readonly string[] };

export function decideLand(facts: LandFacts): LandDecision {
  const reasons: string[] = [];
  if (!facts.flightDirectorGo) {
    reasons.push("the Flight Director has not given a Go");
  }
  const passing = facts.evidence.find(
    ({ record }) =>
      record.verdict === "passed" &&
      record.sha === facts.headSha &&
      record.missionId === facts.missionId &&
      record.scopeLockId === facts.scopeLockId &&
      record.briefDigest === facts.briefDigest,
  );
  if (passing === undefined) {
    reasons.push(`no passing evidence for ${facts.headSha} under Scope Lock ${facts.scopeLockId} on this mission and Brief`);
  }
  if (facts.mergeBase !== facts.baseSha) {
    reasons.push(`the branch is behind the base: it forks from ${facts.mergeBase}, the base is at ${facts.baseSha}`);
  }
  if (facts.review === undefined) {
    reasons.push("there is no Independent Review verdict");
  } else if (facts.review.sha !== facts.headSha) {
    reasons.push(`the review covers ${facts.review.sha}, not ${facts.headSha}`);
  } else if (facts.review.blocking.length > 0) {
    reasons.push(`the review has ${facts.review.blocking.length} blocking finding(s)`);
  }
  const outside = facts.changedPaths.filter((path) => !isAllowed(path, facts.allowedFiles));
  if (outside.length > 0) {
    reasons.push(`changes outside the allowed files: ${outside.join(", ")}`);
  }
  return passing !== undefined && reasons.length === 0
    ? { go: true, evidencePath: passing.path }
    : { go: false, reasons };
}

export async function land(facts: LandFacts, pullRequest: number, forge: Pick<Forge, "merge">): Promise<LandResult> {
  const decision = decideLand(facts);
  if (!decision.go) {
    return { landed: false, reasons: decision.reasons };
  }
  try {
    const mergedSha = await forge.merge(pullRequest, facts.headSha);
    return { landed: true, mergedSha, evidencePath: decision.evidencePath };
  } catch (error) {
    return { landed: false, reasons: [`the merge was refused: ${(error as Error).message}`] };
  }
}

export type GatherInput = {
  readonly stationPath: string;
  readonly baseBranch: string;
  readonly headSha: string;
  readonly missionId: string;
  readonly scopeLockId: number;
  readonly briefDigest: string;
  readonly evidenceRoot: string;
  readonly review: ReviewVerdict | undefined;
  readonly allowedFiles: readonly string[];
  readonly flightDirectorGo: boolean;
};

export function gatherLandFacts(input: GatherInput): LandFacts {
  git(input.stationPath, ["fetch", "--quiet", "origin", input.baseBranch]);
  const baseSha = git(input.stationPath, ["rev-parse", `origin/${input.baseBranch}^{commit}`]);
  const mergeBase = git(input.stationPath, ["merge-base", input.headSha, baseSha]);
  const changedPaths = git(input.stationPath, ["diff", "--name-only", "-z", "--no-renames", mergeBase, input.headSha])
    .split("\0")
    .filter(Boolean);
  return {
    missionId: input.missionId,
    scopeLockId: input.scopeLockId,
    briefDigest: input.briefDigest,
    headSha: input.headSha,
    baseSha,
    mergeBase,
    evidence: readEvidence(input.evidenceRoot, input.missionId),
    review: input.review,
    changedPaths,
    allowedFiles: input.allowedFiles,
    flightDirectorGo: input.flightDirectorGo,
  };
}

export function readEvidence(evidenceRoot: string, missionId: string): StoredEvidence[] {
  const directory = join(evidenceRoot, missionId, "evidence");
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const path = join(directory, name);
      return { path, record: JSON.parse(readFileSync(path, "utf8")) as Evidence };
    });
}

function isAllowed(path: string, allowedFiles: readonly string[]): boolean {
  return allowedFiles.some((allowed) =>
    allowed.endsWith("/**") ? path.startsWith(allowed.slice(0, -2)) : path === allowed,
  );
}
