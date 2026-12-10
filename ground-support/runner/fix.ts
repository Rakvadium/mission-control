import type { Station } from "./catalog.ts";
import {
  acceptedReproduce,
  acceptedStages,
  type Budget,
  buildTree,
  diffPaths,
  type FixAttempt,
  type FixRecord,
  isAncestor,
  planChanged,
  plannedStages,
  probe,
  recordAttempt,
  safeModeReason,
  settleSuspects,
  type Tree,
  testFiles,
  trackProgress,
  verdictOf,
} from "./gate.ts";
import { changedPaths, git, removeWorktree } from "./git.ts";
import { matchesAny } from "./glob.ts";
import type { ScopeLock } from "./scope-lock.ts";
import { verify } from "./verify.ts";

export type FixRequest = {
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

export async function fix(request: FixRequest): Promise<FixAttempt> {
  const { lock, station, dockPath } = request;
  const head = git(dockPath, ["rev-parse", "HEAD"]);
  const attempt = { gate: "fix" as const, missionId: request.missionId, scopeLockId: lock.id, head };
  const refuse = (reasons: string[]): FixAttempt =>
    recordAttempt(request.recordsDir, { ...attempt, verdict: "refused" as const, reasons, steps: [], charged: false, flakes: [] });

  const exhausted = safeModeReason(request.recordsDir, request.budget);
  if (exhausted !== undefined) {
    return recordAttempt(request.recordsDir, { ...attempt, verdict: "safe-mode" as const, reasons: [exhausted], steps: [], charged: false, flakes: [] });
  }

  const reproduced = acceptedReproduce(request.recordsDir, lock.id);
  if (reproduced === undefined) {
    return refuse([`Scope Lock ${lock.id} has no accepted Reproduce; run mc reproduce first`]);
  }
  const staged = acceptedStages(request.recordsDir, lock.id);
  const planned = plannedStages(lock);
  if (staged.length < planned - 1) {
    return refuse([`Scope Lock ${lock.id} approved a Flight Plan of ${planned} Stages and has ${staged.length} accepted, so this is Stage ${staged.length + 1}, not the last; submit it as a Stage`]);
  }
  const changedPlan = planChanged(lock, dockPath);
  if (changedPlan !== undefined) {
    return recordAttempt(request.recordsDir, { ...attempt, verdict: "hold" as const, reasons: [changedPlan], steps: [], charged: false, flakes: [] });
  }
  const dirty = changedPaths(dockPath);
  if (dirty.length > 0) {
    return refuse([`the Dock has uncommitted changes: ${dirty.join(", ")}`]);
  }
  const lastStage = staged.at(-1);
  if (lastStage === undefined && !isAncestor(dockPath, reproduced.commit, head)) {
    return refuse([`HEAD doesn't descend from the accepted Reproduce commit ${reproduced.commit}`]);
  }
  if (lastStage !== undefined && (!isAncestor(dockPath, lastStage.sha, head) || diffPaths(dockPath, lastStage.sha, head).length === 0)) {
    return refuse([`the last Stage must be a new commit on top of the accepted Stage ${lastStage.stage} commit ${lastStage.sha} that changes its tree`]);
  }
  const outside = diffPaths(dockPath, lock.baseSha, head).filter((path) => !matchesAny(path, lock.allowedFiles));
  if (outside.length > 0) {
    return refuse([`changes outside the allowed files: ${outside.join(", ")}`]);
  }
  const owning = station.checks.find((check) => check.name === reproduced.check);
  if (owning?.cases === undefined) {
    return refuse([`check ${reproduced.check} doesn't exist or declares no cases command`]);
  }

  const progress = trackProgress(request.recordsDir, "fix");
  const run = probe(request.env, progress);
  const inTree = async (tree: Tree, body: (tree: Tree) => Promise<void>): Promise<void> => {
    try {
      if (await run.setup(tree, station.setup)) {
        await body(tree);
      }
    } finally {
      removeWorktree(station.path, tree.checkout);
    }
  };

  let evidencePath: string | undefined;
  let testsChanged = false;
  try {
    const allTests = [...new Set([...testFiles(dockPath, lock.baseSha, station.testPaths), ...testFiles(dockPath, head, station.testPaths)])];
    await inTree(
      buildTree(station, request.scratchRoot, `${request.missionId}-fix-base`, lock.baseSha, { dir: dockPath, sha: head }, allTests),
      async (tree) => {
        await run.testCase(tree, owning, "only", reproduced, "failed", "the test must still run and fail on the base code with HEAD's test files");
      },
    );

    testsChanged = reproduced.testPaths.length > 0 && diffPaths(dockPath, reproduced.commit, head, reproduced.testPaths).length > 0;
    if (testsChanged && verdictOf(run) !== "refused") {
      await inTree(
        buildTree(station, request.scratchRoot, `${request.missionId}-fix-original`, head, { dir: dockPath, sha: reproduced.commit }, reproduced.testPaths),
        async (tree) => {
          await run.testCase(
            tree,
            owning,
            "only",
            reproduced,
            "passed",
            "the test files changed since Reproduce, so the original test must pass on the fixed code",
            "hold",
          );
        },
      );
    }

    if (verdictOf(run) === "accepted") {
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
          run.refusals.push(`a check changed the checkout during the full Verify at HEAD; evidence: ${outcome.evidencePath}`);
        } else if (failedSetup || stalled) {
          run.infrastructure.push(`the full Verify at HEAD hit a setup error or timeout; evidence: ${outcome.evidencePath}`);
        } else {
          run.suspects.push(...station.checks.filter((check) => failing.has(check.name)));
        }
      }
      await settleSuspects(run, station, request.scratchRoot, `${request.missionId}-fix-base`, lock.baseSha, request.env, `; evidence: ${evidencePath}`);
    }
  } finally {
    progress.clear();
  }

  const verdict = verdictOf(run);
  const record: FixRecord | undefined =
    verdict === "accepted" && evidencePath !== undefined ? { sha: head, reproduceCommit: reproduced.commit, testsChanged, evidencePath } : undefined;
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
