import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CatalogCheck, Station } from "./catalog.ts";
import { changedPaths, git, removeWorktree } from "./git.ts";
import { matchesAny } from "./glob.ts";
import { type CheckResult, runCheck } from "./run-check.ts";
import type { ScopeLock } from "./scope-lock.ts";
import { type CaseOutcome, runCase } from "./test-case.ts";

export type TestTarget = { readonly check: string; readonly file: string; readonly name: string };

export type ReproduceRecord = TestTarget & {
  readonly kind: "commit" | "overlay";
  readonly commit: string;
  readonly baseSha: string;
  readonly testPaths: readonly string[];
};

export type GateStep = { readonly name: string; readonly outcome: string; readonly expected: string };

export type GateAttempt = {
  readonly gate: "reproduce";
  readonly missionId: string;
  readonly scopeLockId: number;
  readonly at: string;
  readonly head: string;
  readonly verdict: "accepted" | "refused" | "infrastructure";
  readonly reasons: readonly string[];
  readonly steps: readonly GateStep[];
  readonly record?: ReproduceRecord;
};

export type ReproduceRequest = {
  readonly missionId: string;
  readonly lock: ScopeLock;
  readonly recordsDir: string;
  readonly station: Station;
  readonly dockPath: string;
  readonly target: TestTarget;
  readonly env: Readonly<Record<string, string>>;
  readonly scratchRoot: string;
};

export async function reproduce(request: ReproduceRequest): Promise<GateAttempt> {
  const { lock, station, dockPath, target } = request;
  const head = git(dockPath, ["rev-parse", "HEAD"]);
  const base = { missionId: request.missionId, scopeLockId: lock.id, head };
  const refuse = (reasons: string[]): GateAttempt => record(request, { ...base, verdict: "refused", reasons, steps: [] });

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

  const testPaths = changed.filter((path) => matchesAny(path, station.testPaths));
  mkdirSync(request.scratchRoot, { recursive: true });
  const checkout = mkdtempSync(join(request.scratchRoot, `${request.missionId}-reproduce-`));
  try {
    git(station.path, ["worktree", "add", "--quiet", "--detach", checkout, lock.baseSha]);
    const tree = overlayTests(checkout, dockPath, head, lock.baseSha, station.testPaths);
    const { steps, refusals, infrastructure } = await evaluate(request, owning, checkout, tree);
    const verdict = refusals.length > 0 ? "refused" : infrastructure.length > 0 ? "infrastructure" : "accepted";
    const accepted: ReproduceRecord = { ...target, kind, commit: head, baseSha: lock.baseSha, testPaths };
    return record(request, {
      ...base,
      verdict,
      reasons: [...refusals, ...infrastructure],
      steps,
      ...(verdict === "accepted" ? { record: accepted } : {}),
    });
  } finally {
    removeWorktree(station.path, checkout);
  }
}

export function acceptedReproduce(recordsDir: string, scopeLockId: number): ReproduceRecord | undefined {
  return gateAttempts(recordsDir).find((attempt) => attempt.scopeLockId === scopeLockId && attempt.verdict === "accepted")
    ?.record;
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

async function evaluate(
  request: ReproduceRequest,
  owning: CatalogCheck,
  checkout: string,
  tree: string,
): Promise<{ steps: GateStep[]; refusals: string[]; infrastructure: string[] }> {
  const { station, target, env } = request;
  const steps: GateStep[] = [];
  const refusals: string[] = [];
  const infrastructure: string[] = [];
  const untouched = (name: string): boolean => {
    const moved = git(checkout, ["rev-parse", "HEAD"]) !== tree;
    const paths = changedPaths(checkout);
    if (moved || paths.length > 0) {
      refusals.push(`${name} changed the checkout: ${paths.join(", ") || "HEAD moved"}`);
      return false;
    }
    return true;
  };

  for (const step of station.setup) {
    const result = await runCheck({ ...step, cwd: checkout, env });
    steps.push({ name: step.name, outcome: result.outcome, expected: "passed" });
    if (!untouched(step.name)) {
      return { steps, refusals, infrastructure };
    }
    if (result.outcome !== "passed") {
      infrastructure.push(`setup step ${step.name} ${result.outcome}`);
      return { steps, refusals, infrastructure };
    }
  }

  const cases: [string, "only" | "except", CaseOutcome, string][] = [
    [`${target.name} (only)`, "only", "failed", "the named test must run and fail on the base code"],
    [`${owning.name} without ${target.name}`, "except", "passed", `the rest of ${owning.name} must pass`],
  ];
  for (const [label, mode, expected, rule] of cases) {
    const { outcome } = await runCase({ check: owning, mode, file: target.file, name: target.name, cwd: checkout, env });
    steps.push({ name: label, outcome, expected });
    if (!untouched(label)) {
      return { steps, refusals, infrastructure };
    }
    if (outcome === "setup-error") {
      infrastructure.push(`${label} hit a setup error`);
    } else if (outcome !== expected) {
      refusals.push(`${rule}, but it was ${outcome}`);
    }
  }

  for (const check of station.checks.filter((candidate) => candidate.name !== owning.name)) {
    const result: CheckResult = await runCheck({ ...check, cwd: checkout, env });
    steps.push({ name: check.name, outcome: result.outcome, expected: "passed" });
    if (!untouched(check.name)) {
      return { steps, refusals, infrastructure };
    }
    if (result.outcome === "timed-out" || result.outcome === "not-started") {
      infrastructure.push(`${check.name} ${result.outcome}`);
    } else if (result.outcome !== "passed") {
      refusals.push(`${check.name} must pass, but it failed`);
    }
  }
  return { steps, refusals, infrastructure };
}

function overlayTests(checkout: string, dockPath: string, head: string, baseSha: string, testPaths: readonly string[]): string {
  const tests = (sha: string): string[] =>
    git(dockPath, ["ls-tree", "-r", "-z", "--name-only", sha])
      .split("\0")
      .filter((path) => path !== "" && matchesAny(path, testPaths));
  const atHead = tests(head);
  for (const path of tests(baseSha).filter((path) => !atHead.includes(path))) {
    rmSync(join(checkout, path), { force: true });
  }
  for (const path of atHead) {
    mkdirSync(dirname(join(checkout, path)), { recursive: true });
    writeFileSync(
      join(checkout, path),
      execFileSync("git", ["-c", "core.longpaths=true", "show", `${head}:${path}`], { cwd: dockPath, maxBuffer: 256 * 1024 * 1024 }),
    );
  }
  git(checkout, ["add", "--all"]);
  git(checkout, ["-c", "user.name=mission-control", "-c", "user.email=runner@mission-control.invalid", "commit", "--quiet", "--allow-empty", "--no-verify", "-m", "Reproduce tree"]);
  return git(checkout, ["rev-parse", "HEAD"]);
}

function diffPaths(cwd: string, from: string, to: string): string[] {
  return git(cwd, ["diff", "--name-only", "-z", "--no-renames", from, to]).split("\0").filter(Boolean);
}

function isAncestor(cwd: string, ancestor: string, descendant: string): boolean {
  try {
    git(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
}

function record(request: ReproduceRequest, attempt: Omit<GateAttempt, "gate" | "at">): GateAttempt {
  const full: GateAttempt = { gate: "reproduce", at: new Date().toISOString(), ...attempt };
  const directory = join(request.recordsDir, "gates");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${full.at.replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}.json`);
  writeFileSync(`${path}.tmp`, `${JSON.stringify(full, null, 2)}\n`, { flag: "wx" });
  renameSync(`${path}.tmp`, path);
  return full;
}
