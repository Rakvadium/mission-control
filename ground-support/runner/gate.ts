import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CatalogCheck, Station } from "./catalog.ts";
import { changedPaths, git } from "./git.ts";
import { matchesAny } from "./glob.ts";
import { runCheck } from "./run-check.ts";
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

export type GateStep = { readonly name: string; readonly outcome: string; readonly expected: string };

export type Verdict = "accepted" | "refused" | "hold" | "infrastructure";

type AttemptBase = {
  readonly missionId: string;
  readonly scopeLockId: number;
  readonly at: string;
  readonly head: string;
  readonly verdict: Verdict;
  readonly reasons: readonly string[];
  readonly steps: readonly GateStep[];
};

export type GateAttempt =
  | (AttemptBase & { readonly gate: "reproduce"; readonly record?: ReproduceRecord })
  | (AttemptBase & { readonly gate: "fix"; readonly record?: FixRecord });

export type ReproduceAttempt = Extract<GateAttempt, { readonly gate: "reproduce" }>;

export type FixAttempt = Extract<GateAttempt, { readonly gate: "fix" }>;

type Unrecorded<T> = T extends unknown ? Omit<T, "at"> : never;

export function recordAttempt<A extends Unrecorded<GateAttempt>>(recordsDir: string, attempt: A): A & { readonly at: string } {
  const full = { ...attempt, at: new Date().toISOString() };
  const directory = join(recordsDir, "gates");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${full.at.replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}.json`);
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

export function acceptedFix(recordsDir: string, scopeLockId: number, sha: string): FixRecord | undefined {
  for (const attempt of gateAttempts(recordsDir)) {
    if (attempt.gate === "fix" && attempt.scopeLockId === scopeLockId && attempt.verdict === "accepted" && attempt.record?.sha === sha) {
      return attempt.record;
    }
  }
  return undefined;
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

export function probe(env: Readonly<Record<string, string>>) {
  const steps: GateStep[] = [];
  const refusals: string[] = [];
  const holds: string[] = [];
  const infrastructure: string[] = [];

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
    async setup(tree: Tree, setup: readonly Step[]): Promise<boolean> {
      for (const step of setup) {
        const result = await runCheck({ ...step, cwd: tree.checkout, env });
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
      const { outcome } = await runCase({ check, mode, file: target.file, name: target.name, cwd: tree.checkout, env });
      steps.push({ name: label, outcome, expected });
      if (!untouched(tree, label)) {
        return false;
      }
      if (outcome === "setup-error") {
        infrastructure.push(`${label} hit a setup error`);
      } else if (outcome !== expected) {
        (onMismatch === "hold" ? holds : refusals).push(`${rule}, but it was ${outcome}`);
      }
      return true;
    },
    async check(tree: Tree, check: CatalogCheck): Promise<boolean> {
      const result = await runCheck({ ...check, cwd: tree.checkout, env });
      steps.push({ name: check.name, outcome: result.outcome, expected: "passed" });
      if (!untouched(tree, check.name)) {
        return false;
      }
      if (result.outcome === "timed-out" || result.outcome === "not-started") {
        infrastructure.push(`${check.name} ${result.outcome}`);
      } else if (result.outcome !== "passed") {
        refusals.push(`${check.name} must pass, but it failed`);
      }
      return true;
    },
  };
}
