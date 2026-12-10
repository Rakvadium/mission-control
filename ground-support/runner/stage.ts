import type { Station } from "./catalog.ts";
import {
  acceptedReproduce,
  acceptedStages,
  type Budget,
  buildTree,
  diffPaths,
  isAncestor,
  planChanged,
  plannedStages,
  probe,
  recordAttempt,
  safeModeReason,
  settleSuspects,
  type StageAttempt,
  type StageRecord,
  trackProgress,
  verdictOf,
} from "./gate.ts";
import { changedPaths, git, removeWorktree } from "./git.ts";
import { matchesAny } from "./glob.ts";
import type { ScopeLock } from "./scope-lock.ts";

export type StageRequest = {
  readonly missionId: string;
  readonly lock: ScopeLock;
  readonly recordsDir: string;
  readonly station: Station;
  readonly dockPath: string;
  readonly env: Readonly<Record<string, string>>;
  readonly scratchRoot: string;
  readonly budget: Budget;
};

export async function stage(request: StageRequest): Promise<StageAttempt> {
  const { lock, station, dockPath } = request;
  const head = git(dockPath, ["rev-parse", "HEAD"]);
  const attempt = { gate: "stage" as const, missionId: request.missionId, scopeLockId: lock.id, head };
  const refuse = (reasons: string[]): StageAttempt =>
    recordAttempt(request.recordsDir, { ...attempt, verdict: "refused" as const, reasons, steps: [], charged: false, flakes: [] });

  const exhausted = safeModeReason(request.recordsDir, request.budget);
  if (exhausted !== undefined) {
    return recordAttempt(request.recordsDir, { ...attempt, verdict: "safe-mode" as const, reasons: [exhausted], steps: [], charged: false, flakes: [] });
  }
  const reproduced = acceptedReproduce(request.recordsDir, lock.id);
  if (reproduced === undefined) {
    return refuse([`Scope Lock ${lock.id} has no accepted Reproduce; the predicate comes first`]);
  }
  if (lock.flightPlan === undefined) {
    return refuse([`Scope Lock ${lock.id} approved no Flight Plan; mc approve --stages records one`]);
  }
  const staged = acceptedStages(request.recordsDir, lock.id);
  const planned = plannedStages(lock);
  if (staged.length >= planned - 1) {
    return refuse([`Scope Lock ${lock.id} approved a Flight Plan of ${planned} Stages and has ${staged.length} accepted, so the next submission is the last Stage, which the Fix gate verifies`]);
  }
  const changedPlan = planChanged(lock, dockPath);
  if (changedPlan !== undefined) {
    return recordAttempt(request.recordsDir, { ...attempt, verdict: "hold" as const, reasons: [changedPlan], steps: [], charged: false, flakes: [] });
  }
  const dirty = changedPaths(dockPath);
  if (dirty.length > 0) {
    return refuse([`the Dock has uncommitted changes: ${dirty.join(", ")}`]);
  }
  const number = staged.length + 1;
  const previous = staged.at(-1)?.sha ?? reproduced.commit;
  if (!isAncestor(dockPath, previous, head) || diffPaths(dockPath, previous, head).length === 0) {
    return refuse([`Stage ${number} must be a new commit on top of ${previous} that changes its tree`]);
  }
  const outside = diffPaths(dockPath, lock.baseSha, head).filter((path) => !matchesAny(path, lock.allowedFiles));
  if (outside.length > 0) {
    return refuse([`changes outside the allowed files: ${outside.join(", ")}`]);
  }
  const predicate = reproduced.testPaths.length > 0 ? diffPaths(dockPath, reproduced.commit, head, reproduced.testPaths) : [];
  if (predicate.length > 0) {
    return refuse([`Stage ${number} changes the predicate's test files (${predicate.join(", ")}); only the last Stage may, where the Fix gate's Oracle Protection judges the change`]);
  }
  const owning = station.checks.find((check) => check.name === reproduced.check);
  if (owning?.cases === undefined) {
    return refuse([`check ${reproduced.check} doesn't exist or declares no cases command`]);
  }

  const progress = trackProgress(request.recordsDir, "stage");
  const run = probe(request.env, progress);
  try {
    const tree = buildTree(station, request.scratchRoot, `${request.missionId}-stage`, head, { dir: dockPath, sha: head }, []);
    try {
      if (await run.setup(tree, station.setup)) {
        if (await run.testCase(tree, owning, "except", reproduced, "passed", `the rest of ${owning.name} must pass`)) {
          for (const check of station.checks.filter((candidate) => candidate.name !== owning.name)) {
            if (!(await run.check(tree, check))) {
              break;
            }
          }
        }
      }
    } finally {
      removeWorktree(station.path, tree.checkout);
    }
    await settleSuspects(run, station, request.scratchRoot, `${request.missionId}-stage-base`, lock.baseSha, request.env);
  } finally {
    progress.clear();
  }
  const verdict = verdictOf(run);
  const record: StageRecord = { sha: head, stage: number, stages: planned };
  return recordAttempt(request.recordsDir, {
    ...attempt,
    verdict,
    reasons: [...run.refusals, ...run.holds, ...run.infrastructure],
    steps: run.steps,
    charged: verdict === "refused",
    flakes: run.flakes,
    ...(verdict === "accepted" ? { record } : {}),
  });
}
