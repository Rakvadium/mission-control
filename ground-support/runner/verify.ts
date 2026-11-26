import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { changedPaths, git } from "./git.ts";
import { type Check, type CheckResult, runCheck } from "./run-check.ts";

export type Step = Omit<Check, "cwd" | "env">;

export type VerifyRequest = {
  readonly missionId: string;
  readonly briefDigest: string;
  readonly stationPath: string;
  readonly sha: string;
  readonly baseSha: string;
  readonly setup: readonly Step[];
  readonly checks: readonly Step[];
  readonly env: Readonly<Record<string, string>>;
  readonly scratchRoot: string;
  readonly evidenceRoot: string;
};

export type StepRecord = {
  readonly phase: "setup" | "check";
  readonly result: CheckResult;
  readonly checkoutChanged?: { readonly head: string; readonly paths: readonly string[] };
};

export type Evidence = {
  readonly missionId: string;
  readonly briefDigest: string;
  readonly sha: string;
  readonly baseSha: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly verdict: "passed" | "failed";
  readonly steps: readonly StepRecord[];
};

export type VerifyOutcome = {
  readonly evidence: Evidence;
  readonly evidencePath: string;
  readonly cleanupError?: string;
};

export async function verify(request: VerifyRequest): Promise<VerifyOutcome> {
  const startedAt = new Date().toISOString();
  mkdirSync(request.scratchRoot, { recursive: true });
  const checkout = mkdtempSync(join(request.scratchRoot, `${request.missionId}-verify-`));
  let outcome: VerifyOutcome;
  try {
    git(request.stationPath, ["worktree", "add", "--quiet", "--detach", checkout, request.sha]);
    outcome = await runSteps(request, checkout, startedAt);
  } catch (error) {
    removeCheckout(request.stationPath, checkout);
    throw error;
  }
  const cleanupError = removeCheckout(request.stationPath, checkout);
  return cleanupError === undefined ? outcome : { ...outcome, cleanupError };
}

async function runSteps(request: VerifyRequest, checkout: string, startedAt: string): Promise<VerifyOutcome> {
  const steps: StepRecord[] = [];
  for (const [phase, list] of [["setup", request.setup], ["check", request.checks]] as const) {
    for (const step of list) {
      const result = await runCheck({ ...step, cwd: checkout, env: request.env });
      const head = git(checkout, ["rev-parse", "HEAD"]);
      const paths = changedPaths(checkout);
      const changed = head !== request.sha || paths.length > 0;
      steps.push(changed ? { phase, result, checkoutChanged: { head, paths } } : { phase, result });
      if (changed || (phase === "setup" && result.outcome !== "passed")) {
        return record(request, startedAt, steps);
      }
    }
  }
  return record(request, startedAt, steps);
}

function removeCheckout(stationPath: string, checkout: string): string | undefined {
  try {
    git(stationPath, ["worktree", "remove", "--force", checkout]);
    return undefined;
  } catch (gitError) {
    try {
      rmSync(checkout, { recursive: true, force: true, maxRetries: 3 });
      git(stationPath, ["worktree", "prune"]);
      return undefined;
    } catch (error) {
      return `could not remove ${checkout}: ${(gitError as Error).message.split("\n")[0]}; ${(error as Error).message}`;
    }
  }
}

function record(request: VerifyRequest, startedAt: string, steps: readonly StepRecord[]): VerifyOutcome {
  const ranEverything = steps.length === request.setup.length + request.checks.length;
  const allClean = steps.every((step) => step.result.outcome === "passed" && step.checkoutChanged === undefined);
  const evidence: Evidence = {
    missionId: request.missionId,
    briefDigest: request.briefDigest,
    sha: request.sha,
    baseSha: request.baseSha,
    startedAt,
    finishedAt: new Date().toISOString(),
    verdict: ranEverything && allClean ? "passed" : "failed",
    steps,
  };
  const directory = join(request.evidenceRoot, request.missionId, "evidence");
  mkdirSync(directory, { recursive: true });
  const name = `${evidence.finishedAt.replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}.json`;
  const evidencePath = join(directory, name);
  const temporary = `${evidencePath}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(evidence, null, 2)}\n`, { flag: "wx" });
  renameSync(temporary, evidencePath);
  return { evidence, evidencePath };
}
