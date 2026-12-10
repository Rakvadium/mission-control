import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CatalogCheck, ProfileSettings, Station } from "./catalog.ts";
import { changedPaths, git, removeWorktree } from "./git.ts";
import { matchesAny } from "./glob.ts";
import { runCheck } from "./run-check.ts";
import type { ScopeLock } from "./scope-lock.ts";
import { type CaseMode, type CaseOutcome, runCase } from "./test-case.ts";
import type { Step } from "./verify.ts";

export type TestTarget = { readonly check: string; readonly file: string; readonly name: string };

export type ReproduceRecord = TestTarget & {
  readonly kind: "commit" | "overlay";
  readonly commit: string;
  readonly baseSha: string;
  readonly testPaths: readonly string[];
};

export type FixRecord = {
  readonly sha: string;
  readonly reproduceCommit: string;
  readonly testsChanged: boolean;
  readonly evidencePath: string;
};

export type StageRecord = {
  readonly sha: string;
  readonly stage: number;
  readonly stages: number;
};

export type VerifyRecord = {
  readonly sha: string;
  readonly evidencePath: string;
};

export type GateStep = { readonly name: string; readonly outcome: string; readonly expected: string };

export type LiveCheckStep = { readonly name: string; readonly status: "running" | "passed" | "failed"; readonly startedAt: string; readonly endedAt?: string };

export type GateProgress = { readonly gate: GateKind; readonly startedAt: string; readonly steps: readonly LiveCheckStep[] };

export type StepObserver = { readonly begin: (name: string) => void; readonly end: (name: string, ok: boolean) => void };

export function trackProgress(recordsDir: string, gate: GateKind): StepObserver & { readonly clear: () => void } {
  const path = join(recordsDir, "progress.json");
  const startedAt = new Date().toISOString();
  const steps: LiveCheckStep[] = [];
  const flush = (): void => {
    try {
      mkdirSync(recordsDir, { recursive: true });
      const data: GateProgress = { gate, startedAt, steps };
      writeFileSync(`${path}.tmp`, `${JSON.stringify(data, null, 2)}\n`);
      renameSync(`${path}.tmp`, path);
    } catch {
    }
  };
  flush();
  return {
    begin(name: string): void {
      steps.push({ name, status: "running", startedAt: new Date().toISOString() });
      flush();
    },
    end(name: string, ok: boolean): void {
      const idx = steps.findLastIndex((s) => s.name === name && s.status === "running");
      if (idx !== -1) {
        steps[idx] = { ...steps[idx]!, status: ok ? "passed" : "failed", endedAt: new Date().toISOString() };
        flush();
      }
    },
    clear(): void {
      try {
        rmSync(path, { force: true });
      } catch {
      }
    },
  };
}

export function readGateProgress(recordsDir: string): GateProgress | undefined {
  const path = join(recordsDir, "progress.json");
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as GateProgress;
  } catch {
    return undefined;
  }
}

export type Verdict = "accepted" | "refused" | "hold" | "infrastructure" | "safe-mode";

type AttemptBase = {
  readonly missionId: string;
  readonly scopeLockId: number;
  readonly at: string;
  readonly head: string;
  readonly verdict: Verdict;
  readonly reasons: readonly string[];
  readonly steps: readonly GateStep[];
  readonly charged: boolean;
  readonly flakes: readonly string[];
};

export type GateAttempt =
  | (AttemptBase & { readonly gate: "reproduce"; readonly record?: ReproduceRecord })
  | (AttemptBase & { readonly gate: "stage"; readonly record?: StageRecord })
  | (AttemptBase & { readonly gate: "fix"; readonly record?: FixRecord })
  | (AttemptBase & { readonly gate: "verify"; readonly record?: VerifyRecord });

export type ReproduceAttempt = Extract<GateAttempt, { readonly gate: "reproduce" }>;

export type StageAttempt = Extract<GateAttempt, { readonly gate: "stage" }>;

export type FixAttempt = Extract<GateAttempt, { readonly gate: "fix" }>;

export type VerifyAttempt = Extract<GateAttempt, { readonly gate: "verify" }>;

export type GateKind = GateAttempt["gate"];

export type VerifiedRecord = Extract<NonNullable<GateAttempt["record"]>, { readonly sha: string; readonly evidencePath: string }>;

type GateKindSpec = {
  readonly title: string;
  readonly waiting: string;
  readonly needs: readonly GateKind[];
  readonly accepts: (lock: ScopeLock) => number;
  readonly takesTest: boolean;
  readonly verifiesHead: boolean;
};

export const GATE_KINDS: Readonly<Record<GateKind, GateKindSpec>> = {
  reproduce: { title: "Reproduce", waiting: "the Crew is writing the failing test", needs: [], accepts: () => 1, takesTest: true, verifiesHead: false },
  stage: { title: "Stage", waiting: "the Crew is flying its Flight Plan", needs: ["reproduce"], accepts: (lock) => plannedStages(lock) - 1, takesTest: false, verifiesHead: false },
  fix: { title: "Fix", waiting: "the Crew is writing the fix", needs: ["reproduce"], accepts: () => 1, takesTest: false, verifiesHead: true },
  verify: { title: "Verify", waiting: "the Crew is writing the change", needs: [], accepts: () => 1, takesTest: false, verifiesHead: true },
};

export function isGateKind(value: unknown): value is GateKind {
  return typeof value === "string" && Object.hasOwn(GATE_KINDS, value);
}

export function gateSequenceProblem(gates: readonly GateKind[]): string | undefined {
  if (gates.length === 0) {
    return "names no gate";
  }
  for (const [index, gate] of gates.entries()) {
    if (gates.indexOf(gate) !== index) {
      return `runs the ${gate} gate twice`;
    }
    const missing = GATE_KINDS[gate].needs.find((need) => !gates.slice(0, index).includes(need));
    if (missing !== undefined) {
      return `runs the ${gate} gate without the ${missing} gate before it`;
    }
  }
  const last = finalGate(gates);
  return GATE_KINDS[last].verifiesHead ? undefined : `ends with the ${last} gate, which doesn't verify HEAD`;
}

export function finalGate(gates: readonly GateKind[]): GateKind {
  const last = gates.at(-1);
  if (last === undefined) {
    throw new Error("a Profile runs at least one gate");
  }
  return last;
}

type Unrecorded<T> = T extends unknown ? Omit<T, "at"> : never;

export function recordAttempt<A extends Unrecorded<GateAttempt>>(recordsDir: string, attempt: A): A & { readonly at: string } {
  const full = { ...attempt, at: new Date().toISOString() };
  const directory = join(recordsDir, "gates");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${full.at.replace(/[:.]/g, "-")}-${process.hrtime.bigint().toString().padStart(20, "0")}.json`);
  writeFileSync(`${path}.tmp`, `${JSON.stringify(full, null, 2)}\n`, { flag: "wx" });
  renameSync(`${path}.tmp`, path);
  return full;
}

export function gateAttempts(recordsDir: string): GateAttempt[] {
  const directory = join(recordsDir, "gates");
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(directory, name), "utf8")) as GateAttempt);
}

export function acceptedReproduce(recordsDir: string, scopeLockId: number): ReproduceRecord | undefined {
  for (const attempt of gateAttempts(recordsDir)) {
    if (attempt.gate === "reproduce" && attempt.scopeLockId === scopeLockId && attempt.verdict === "accepted") {
      return attempt.record;
    }
  }
  return undefined;
}

export function plannedStages(lock: ScopeLock): number {
  return lock.flightPlan?.stages ?? 1;
}

export function acceptedAttempts(recordsDir: string, gate: GateKind, scopeLockId: number): GateAttempt[] {
  return gateAttempts(recordsDir).filter((attempt) => attempt.gate === gate && attempt.scopeLockId === scopeLockId && attempt.verdict === "accepted");
}

export function acceptedStages(recordsDir: string, scopeLockId: number): StageRecord[] {
  return acceptedAttempts(recordsDir, "stage", scopeLockId).flatMap((attempt) => (attempt.gate === "stage" && attempt.record !== undefined ? [attempt.record] : []));
}

export function gateDone(recordsDir: string, gate: GateKind, lock: ScopeLock): boolean {
  return acceptedAttempts(recordsDir, gate, lock.id).length >= GATE_KINDS[gate].accepts(lock);
}

export function planChanged(lock: ScopeLock, dockPath: string): string | undefined {
  if (lock.flightPlan === undefined) {
    return undefined;
  }
  const packet = join(dockPath, ".mission", "pre-launch-packet.md");
  const digest = existsSync(packet) ? `sha256:${createHash("sha256").update(readFileSync(packet)).digest("hex")}` : "missing";
  return digest === lock.flightPlan.packetDigest
    ? undefined
    : `the pre-launch packet changed since Scope Lock ${lock.id} approved its Flight Plan; a new plan needs the Flight Director's approval`;
}

export function verifiedAt(recordsDir: string, gate: GateKind, scopeLockId: number, sha: string): VerifiedRecord | undefined {
  for (const attempt of gateAttempts(recordsDir)) {
    const record = attempt.record;
    if (attempt.gate === gate && attempt.scopeLockId === scopeLockId && attempt.verdict === "accepted" && record !== undefined && "evidencePath" in record && record.sha === sha) {
      return record;
    }
  }
  return undefined;
}

export function nextGate(recordsDir: string, lock: ScopeLock, gates: readonly GateKind[]): GateKind {
  return gates.slice(0, -1).find((gate) => !gateDone(recordsDir, gate, lock)) ?? finalGate(gates);
}

export function verdictOf(probe: Pick<Probe, "refusals" | "holds" | "infrastructure">): Verdict {
  if (probe.refusals.length > 0) {
    return "refused";
  }
  if (probe.holds.length > 0) {
    return "hold";
  }
  return probe.infrastructure.length > 0 ? "infrastructure" : "accepted";
}

export function diffPaths(cwd: string, from: string, to: string, paths: readonly string[] = []): string[] {
  const scope = paths.length > 0 ? ["--", ...paths] : [];
  return git(cwd, ["diff", "--name-only", "-z", "--no-renames", from, to, ...scope]).split("\0").filter(Boolean);
}

export function isAncestor(cwd: string, ancestor: string, descendant: string): boolean {
  try {
    git(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
}

export function testFiles(cwd: string, sha: string, patterns: readonly string[]): string[] {
  return git(cwd, ["ls-tree", "-r", "-z", "--name-only", sha])
    .split("\0")
    .filter((path) => path !== "" && matchesAny(path, patterns));
}

export type Tree = { readonly checkout: string; readonly sha: string };

export function buildTree(
  station: Station,
  scratchRoot: string,
  label: string,
  startSha: string,
  source: { readonly dir: string; readonly sha: string },
  paths: readonly string[],
): Tree {
  mkdirSync(scratchRoot, { recursive: true });
  const checkout = mkdtempSync(join(scratchRoot, `${label}-`));
  git(station.path, ["worktree", "add", "--quiet", "--detach", checkout, startSha]);
  const present = new Set(git(source.dir, ["ls-tree", "-r", "-z", "--name-only", source.sha]).split("\0"));
  for (const path of paths) {
    const target = join(checkout, path);
    if (present.has(path)) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(
        target,
        execFileSync("git", ["-c", "core.longpaths=true", "show", `${source.sha}:${path}`], { cwd: source.dir, maxBuffer: 256 * 1024 * 1024 }),
      );
    } else {
      rmSync(target, { force: true });
    }
  }
  git(checkout, ["add", "--all"]);
  git(checkout, ["-c", "user.name=mission-control", "-c", "user.email=runner@mission-control.invalid", "commit", "--quiet", "--allow-empty", "--no-verify", "-m", label]);
  return { checkout, sha: git(checkout, ["rev-parse", "HEAD"]) };
}

export type Probe = ReturnType<typeof probe>;

export function probe(env: Readonly<Record<string, string>>, observer?: StepObserver) {
  const steps: GateStep[] = [];
  const refusals: string[] = [];
  const holds: string[] = [];
  const infrastructure: string[] = [];
  const flakes: string[] = [];
  const suspects: CatalogCheck[] = [];

  const untouched = (tree: Tree, name: string): boolean => {
    const moved = git(tree.checkout, ["rev-parse", "HEAD"]) !== tree.sha;
    const paths = changedPaths(tree.checkout);
    if (moved || paths.length > 0) {
      refusals.push(`${name} changed the checkout: ${paths.join(", ") || "HEAD moved"}`);
      return false;
    }
    return true;
  };

  return {
    steps,
    refusals,
    holds,
    infrastructure,
    flakes,
    suspects,
    async setup(tree: Tree, setup: readonly Step[]): Promise<boolean> {
      for (const step of setup) {
        observer?.begin(step.name);
        const result = await runCheck({ ...step, cwd: tree.checkout, env });
        observer?.end(step.name, result.outcome === "passed");
        steps.push({ name: step.name, outcome: result.outcome, expected: "passed" });
        if (!untouched(tree, step.name)) {
          return false;
        }
        if (result.outcome !== "passed") {
          infrastructure.push(`setup step ${step.name} ${result.outcome}`);
          return false;
        }
      }
      return true;
    },
    async testCase(
      tree: Tree,
      check: CatalogCheck,
      mode: CaseMode,
      target: TestTarget,
      expected: CaseOutcome,
      rule: string,
      onMismatch: "refuse" | "hold" = "refuse",
    ): Promise<boolean> {
      const label = mode === "only" ? `${target.name} (only)` : `${check.name} without ${target.name}`;
      let outcome: CaseOutcome = "setup-error";
      for (const pass of [1, 2]) {
        const stepName = pass === 1 ? label : `${label} (rerun)`;
        observer?.begin(stepName);
        outcome = (await runCase({ check, mode, file: target.file, name: target.name, cwd: tree.checkout, env })).outcome;
        observer?.end(stepName, outcome === expected);
        steps.push({ name: stepName, outcome, expected });
        if (!untouched(tree, label)) {
          return false;
        }
        if (outcome === expected || outcome === "setup-error") {
          if (pass === 2 && outcome === expected) {
            flakes.push(label);
          }
          break;
        }
      }
      if (outcome === "setup-error") {
        infrastructure.push(`${label} hit a setup error`);
      } else if (outcome !== expected) {
        (onMismatch === "hold" ? holds : refusals).push(`${rule}, but it was ${outcome}`);
      }
      return true;
    },
    async check(tree: Tree, check: CatalogCheck): Promise<boolean> {
      let outcome = "not-started";
      for (const pass of [1, 2]) {
        const stepName = pass === 1 ? check.name : `${check.name} (rerun)`;
        observer?.begin(stepName);
        outcome = (await runCheck({ ...check, cwd: tree.checkout, env })).outcome;
        observer?.end(stepName, outcome === "passed");
        steps.push({ name: stepName, outcome, expected: "passed" });
        if (!untouched(tree, check.name)) {
          return false;
        }
        if (outcome !== "failed") {
          if (pass === 2 && outcome === "passed") {
            flakes.push(check.name);
          }
          break;
        }
      }
      if (outcome === "timed-out" || outcome === "not-started") {
        infrastructure.push(`${check.name} ${outcome}`);
      } else if (outcome === "failed") {
        suspects.push(check);
      }
      return true;
    },
  };
}

export async function settleSuspects(
  run: Probe,
  station: Station,
  scratchRoot: string,
  label: string,
  baseSha: string,
  env: Readonly<Record<string, string>>,
  evidence = "",
): Promise<void> {
  if (run.suspects.length === 0) {
    return;
  }
  const tree = buildTree(station, scratchRoot, label, baseSha, { dir: station.path, sha: baseSha }, []);
  try {
    const base = probe(env);
    if (!(await base.setup(tree, station.setup))) {
      run.infrastructure.push(`couldn't set up the base to compare ${run.suspects.map((check) => check.name).join(", ")}`);
      return;
    }
    for (const check of run.suspects) {
      const outcome = (await runCheck({ ...check, cwd: tree.checkout, env })).outcome;
      run.steps.push({ name: `${check.name} on the base`, outcome, expected: "passed" });
      if (outcome === "passed") {
        run.refusals.push(`${check.name} must pass, but it failed twice, and it passes on the base${evidence}`);
      } else if (outcome === "failed") {
        run.holds.push(`${check.name} also fails on the base, so the Station is broken there: a base failure for the Flight Director${evidence}`);
      } else {
        run.infrastructure.push(`${check.name} ${outcome} on the base`);
      }
    }
  } finally {
    removeWorktree(station.path, tree.checkout);
  }
}

export function failedAttempts(attempts: readonly GateAttempt[]): GateAttempt[] {
  return attempts.filter((attempt) => attempt.verdict !== "accepted" && attempt.verdict !== "safe-mode");
}

export type Budget = Pick<ProfileSettings, "retryBudget" | "gates">;

export function budgetWindow(attempts: readonly GateAttempt[], budget: Budget): GateAttempt[] {
  const live = attempts.filter((attempt) => attempt.verdict !== "safe-mode");
  return budget.gates.includes("stage") ? live.slice(live.findLastIndex((attempt) => attempt.verdict === "accepted") + 1) : live;
}

export function safeModeReason(recordsDir: string, budget: Budget): string | undefined {
  const { retryBudget } = budget;
  const attempts = budgetWindow(gateAttempts(recordsDir), budget);
  const charged = attempts.filter((attempt) => attempt.charged);
  if (charged.length >= retryBudget) {
    return `the mission has used its retry budget: ${charged.length} real failures of ${retryBudget}`;
  }
  const failed = failedAttempts(attempts).length;
  if (failed >= retryBudget * 3) {
    return `the mission has failed ${failed} gate attempts, the ceiling of ${retryBudget * 3}`;
  }
  const [previous, last] = attempts.slice(-2);
  if (previous?.charged === true && last?.charged === true && sameReasons(previous, last)) {
    return "the same real failure happened twice in a row";
  }
  return undefined;
}

function sameReasons(a: GateAttempt, b: GateAttempt): boolean {
  return a.gate === b.gate && JSON.stringify(a.reasons) === JSON.stringify(b.reasons);
}
