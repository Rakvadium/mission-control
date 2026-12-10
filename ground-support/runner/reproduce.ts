import type { Station } from "./catalog.ts";
import {
  acceptedReproduce,
  type Budget,
  buildTree,
  diffPaths,
  isAncestor,
  probe,
  recordAttempt,
  type ReproduceAttempt,
  type ReproduceRecord,
  safeModeReason,
  settleSuspects,
  type TestTarget,
  testFiles,
  trackProgress,
  verdictOf,
} from "./gate.ts";
import { changedPaths, git, removeWorktree } from "./git.ts";
import { matchesAny } from "./glob.ts";
import type { ScopeLock } from "./scope-lock.ts";

export type ReproduceRequest = {
  readonly missionId: string;
  readonly lock: ScopeLock;
  readonly recordsDir: string;
  readonly station: Station;
  readonly dockPath: string;
  readonly target: TestTarget;
  readonly env: Readonly<Record<string, string>>;
  readonly scratchRoot: string;
  readonly budget: Budget;
};

export async function reproduce(request: ReproduceRequest): Promise<ReproduceAttempt> {
  const { lock, station, dockPath, target } = request;
  const head = git(dockPath, ["rev-parse", "HEAD"]);
  const attempt = { gate: "reproduce" as const, missionId: request.missionId, scopeLockId: lock.id, head };
  const refuse = (reasons: string[]): ReproduceAttempt =>
    recordAttempt(request.recordsDir, { ...attempt, verdict: "refused" as const, reasons, steps: [], charged: false, flakes: [] });

  const exhausted = safeModeReason(request.recordsDir, request.budget);
  if (exhausted !== undefined) {
    return recordAttempt(request.recordsDir, { ...attempt, verdict: "safe-mode" as const, reasons: [exhausted], steps: [], charged: false, flakes: [] });
  }
  if (acceptedReproduce(request.recordsDir, lock.id) !== undefined) {
    return refuse([`Scope Lock ${lock.id} already has an accepted Reproduce; only a new mc approve clears it`]);
  }
  const dirty = changedPaths(dockPath);
  if (dirty.length > 0) {
    return refuse([`the Dock has uncommitted changes: ${dirty.join(", ")}`]);
  }
  const owning = station.checks.find((check) => check.name === target.check);
  if (owning?.cases === undefined) {
    return refuse([`check ${target.check} doesn't exist or declares no cases command`]);
  }
  const changed = diffPaths(dockPath, lock.baseSha, head);
  const outside = changed.filter((path) => !matchesAny(path, lock.allowedFiles));
  if (outside.length > 0) {
    return refuse([`changes outside the allowed files: ${outside.join(", ")}`]);
  }
  const kind = lock.id === 1 ? "commit" : "overlay";
  if (kind === "commit") {
    const parent = git(dockPath, ["rev-parse", `${head}^`]);
    if (parent !== lock.baseSha) {
      return refuse([`the Reproduce commit's parent is ${parent}, not the Scope Lock base ${lock.baseSha}`]);
    }
    const product = changed.filter((path) => !matchesAny(path, station.testPaths));
    if (product.length > 0) {
      return refuse([`the Reproduce commit changes files that aren't tests: ${product.join(", ")}`]);
    }
  } else if (!isAncestor(dockPath, lock.baseSha, head)) {
    return refuse([`HEAD doesn't descend from the Scope Lock base ${lock.baseSha}`]);
  }

  const overlay = [...new Set([...testFiles(dockPath, lock.baseSha, station.testPaths), ...testFiles(dockPath, head, station.testPaths)])];
  const progress = trackProgress(request.recordsDir, "reproduce");
  const run = probe(request.env, progress);
  try {
    const tree = buildTree(station, request.scratchRoot, `${request.missionId}-reproduce`, lock.baseSha, { dir: dockPath, sha: head }, overlay);
    try {
      if (await run.setup(tree, station.setup)) {
        await evaluate(run, tree, station, owning, target);
      }
    } finally {
      removeWorktree(station.path, tree.checkout);
    }
    await settleSuspects(run, station, request.scratchRoot, `${request.missionId}-reproduce-base`, lock.baseSha, request.env);
  } finally {
    progress.clear();
  }
  const verdict = verdictOf(run);
  const record: ReproduceRecord = {
    ...target,
    kind,
    commit: head,
    baseSha: lock.baseSha,
    testPaths: changed.filter((path) => matchesAny(path, station.testPaths)),
  };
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

async function evaluate(
  run: ReturnType<typeof probe>,
  tree: ReturnType<typeof buildTree>,
  station: Station,
  owning: Station["checks"][number],
  target: TestTarget,
): Promise<void> {
  if (!(await run.testCase(tree, owning, "only", target, "failed", "the named test must run and fail on the base code"))) {
    return;
  }
  if (!(await run.testCase(tree, owning, "except", target, "passed", `the rest of ${owning.name} must pass`))) {
    return;
  }
  for (const check of station.checks.filter((candidate) => candidate.name !== owning.name)) {
    if (!(await run.check(tree, check))) {
      return;
    }
  }
}
