import type { Station } from "./catalog.ts";
import { type Budget, diffPaths, probe, recordAttempt, safeModeReason, settleSuspects, trackProgress, verdictOf, type VerifyAttempt, type VerifyRecord } from "./gate.ts";
import { changedPaths, git } from "./git.ts";
import { matchesAny } from "./glob.ts";
import type { ScopeLock } from "./scope-lock.ts";
import { verify } from "./verify.ts";

export type VerifyGateRequest = {
  readonly missionId: string;
  readonly lock: ScopeLock;
  readonly recordsDir: string;
  readonly evidenceRoot: string;
  readonly station: Station;
  readonly dockPath: string;
  readonly env: Readonly<Record<string, string>>;
  readonly scratchRoot: string;
  readonly budget: Budget;
};

export async function verifyGate(request: VerifyGateRequest): Promise<VerifyAttempt> {
  const { lock, station, dockPath } = request;
  const head = git(dockPath, ["rev-parse", "HEAD"]);
  const attempt = { gate: "verify" as const, missionId: request.missionId, scopeLockId: lock.id, head };
  const refuse = (reasons: string[]): VerifyAttempt =>
    recordAttempt(request.recordsDir, { ...attempt, verdict: "refused" as const, reasons, steps: [], charged: false, flakes: [] });

  const exhausted = safeModeReason(request.recordsDir, request.budget);
  if (exhausted !== undefined) {
    return recordAttempt(request.recordsDir, { ...attempt, verdict: "safe-mode" as const, reasons: [exhausted], steps: [], charged: false, flakes: [] });
  }

  const dirty = changedPaths(dockPath);
  if (dirty.length > 0) {
    return refuse([`the Dock has uncommitted changes: ${dirty.join(", ")}`]);
  }
  const changed = diffPaths(dockPath, lock.baseSha, head);
  if (changed.length === 0) {
    return refuse(["HEAD has no changes on top of the Scope Lock base"]);
  }
  const outside = changed.filter((path) => !matchesAny(path, lock.allowedFiles));
  if (outside.length > 0) {
    return refuse([`changes outside the allowed files: ${outside.join(", ")}`]);
  }

  const progress = trackProgress(request.recordsDir, "verify");
  const run = probe(request.env, progress);
  let evidencePath = "";
  try {
    const verifyHead = () => verify({
      missionId: request.missionId,
      scopeLockId: lock.id,
      briefDigest: lock.briefDigest,
      stationPath: station.path,
      sha: head,
      baseSha: lock.baseSha,
      setup: station.setup,
      checks: station.checks,
      env: request.env,
      scratchRoot: request.scratchRoot,
      evidenceRoot: request.evidenceRoot,
      onStep: progress,
    });
    const tampered = (outcome: Awaited<ReturnType<typeof verifyHead>>) => outcome.evidence.steps.some((step) => step.checkoutChanged !== undefined);
    let outcome = await verifyHead();
    run.steps.push({ name: "full Verify at HEAD", outcome: outcome.evidence.verdict, expected: "passed" });
    if (outcome.evidence.verdict !== "passed" && !tampered(outcome)) {
      outcome = await verifyHead();
      run.steps.push({ name: "full Verify at HEAD (rerun)", outcome: outcome.evidence.verdict, expected: "passed" });
      if (outcome.evidence.verdict === "passed") {
        run.flakes.push("full Verify at HEAD");
      }
    }
    evidencePath = outcome.evidencePath;
    if (outcome.evidence.verdict !== "passed") {
      const failedSetup = outcome.evidence.steps.some((step) => step.phase === "setup" && step.result.outcome !== "passed");
      const stalled = outcome.evidence.steps.some((step) => step.result.outcome === "timed-out" || step.result.outcome === "not-started");
      const failing = new Set(outcome.evidence.steps.filter((step) => step.result.outcome === "failed").map((step) => step.result.name));
      if (tampered(outcome)) {
        run.refusals.push(`a check changed the checkout during the full Verify at HEAD; evidence: ${evidencePath}`);
      } else if (failedSetup || stalled) {
        run.infrastructure.push(`the full Verify at HEAD hit a setup error or timeout; evidence: ${evidencePath}`);
      } else {
        run.suspects.push(...station.checks.filter((check) => failing.has(check.name)));
      }
    }
    await settleSuspects(run, station, request.scratchRoot, `${request.missionId}-verify-base`, lock.baseSha, request.env, `; evidence: ${evidencePath}`);
  } finally {
    progress.clear();
  }

  const verdict = verdictOf(run);
  const record: VerifyRecord | undefined = verdict === "accepted" ? { sha: head, evidencePath } : undefined;
  return recordAttempt(request.recordsDir, {
    ...attempt,
    verdict,
    reasons: [...run.refusals, ...run.holds, ...run.infrastructure],
    steps: run.steps,
    charged: verdict === "refused",
    flakes: run.flakes,
    ...(record === undefined ? {} : { record }),
  });
}
