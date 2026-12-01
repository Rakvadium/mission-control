import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Station } from "./catalog.ts";
import { gateAttempts, type GateKind } from "./gate.ts";
import { git, removeWorktree } from "./git.ts";
import { runCheck } from "./run-check.ts";
import { currentScopeLock } from "./scope-lock.ts";

export type Scenario = { readonly name: string; readonly tag: string; readonly dir: string } & (
  | { readonly expect: "fix"; readonly acceptance: string }
  | { readonly expect: "no-fix" }
);

export type DockedMission = { readonly station: Station; readonly baseSha: string; readonly finalGate: GateKind };

export type Grade = {
  readonly missionId: string;
  readonly scenario: string;
  readonly expect: Scenario["expect"];
  readonly sha: string | undefined;
  readonly outcome: "passed" | "failed" | "no-fix" | "no-records" | "error";
  readonly at: string;
};

export function readScenario(simKeys: string, name: string): Scenario {
  const dir = join(simKeys, name);
  const file = join(dir, "key.json");
  if (!/^[a-z0-9-]+$/.test(name) || !existsSync(file)) {
    throw new Error(`no Sim scenario named ${name} in ${simKeys}`);
  }
  const key: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof key !== "object" || key === null) {
    throw new Error(`${file} must hold a JSON object`);
  }
  const { tag, acceptance, expect = "fix" } = key as { tag?: unknown; acceptance?: unknown; expect?: unknown };
  if (typeof tag !== "string" || tag === "") {
    throw new Error(`${file} needs a "tag"`);
  }
  if (expect !== "fix" && expect !== "no-fix") {
    throw new Error(`${file} has "expect" ${JSON.stringify(expect)}; it takes "fix" or "no-fix"`);
  }
  if (expect === "no-fix") {
    return { name, tag, expect, dir };
  }
  if (typeof acceptance !== "string" || !/^[\w.-]+(\/[\w.-]+)*$/.test(acceptance) || acceptance.split("/").some((part) => part === "." || part === "..")) {
    throw new Error(`${file} needs an "acceptance" path relative to the checkout, with / between parts and no . or ..`);
  }
  return { name, tag, expect, acceptance, dir };
}

export function resetScenario(station: Station, scenario: Scenario, docksRoot: string): string {
  if (!station.sim) {
    throw new Error(`${station.name} isn't a Sim Station, so it is never reset`);
  }
  if (existsSync(join(docksRoot, `${station.name}.lock`))) {
    throw new Error(`${station.name} has a Dock; recover that mission before resetting the Station`);
  }
  const sha = git(station.path, ["rev-parse", `${scenario.tag}^{commit}`]);
  git(station.path, ["push", "--quiet", "--force", "origin", `${sha}:refs/heads/${station.baseBranch}`]);
  git(station.path, ["fetch", "--quiet", "origin", station.baseBranch]);
  return sha;
}

function currentFix(recordsDir: string, finalGate: GateKind): string | undefined {
  const lock = currentScopeLock(recordsDir);
  const last = gateAttempts(recordsDir)
    .filter((attempt) => attempt.gate === finalGate && attempt.scopeLockId === lock?.id && attempt.verdict !== "infrastructure")
    .at(-1);
  return lock !== undefined && last?.verdict === "accepted" ? last.head : undefined;
}

export async function gradeMission(
  docked: DockedMission | undefined,
  scenario: Scenario,
  missionId: string,
  recordsDir: string,
  scratchRoot: string,
  gradesDir: string,
): Promise<Grade> {
  if (docked === undefined && gateAttempts(recordsDir).length > 0) {
    throw new Error(`${missionId} has gate records but no state.json`);
  }
  if (docked !== undefined && !docked.station.sim) {
    throw new Error(`${docked.station.name} isn't a Sim Station, so it has no answer key`);
  }
  if (docked !== undefined) {
    const tagged = git(docked.station.path, ["rev-parse", `${scenario.tag}^{commit}`]);
    if (tagged !== docked.baseSha) {
      throw new Error(`${missionId} docked at ${docked.baseSha}, but scenario ${scenario.name} is ${tagged}`);
    }
  }
  const sha = docked === undefined ? undefined : currentFix(recordsDir, docked.finalGate);
  let outcome: Grade["outcome"] = docked === undefined ? "no-records" : scenario.expect === "fix" ? "no-fix" : "passed";
  if (sha !== undefined && scenario.expect === "no-fix") {
    outcome = "failed";
  } else if (sha !== undefined && docked !== undefined && scenario.expect === "fix") {
    mkdirSync(scratchRoot, { recursive: true });
    const checkout = join(mkdtempSync(join(scratchRoot, `${missionId}-grade-`)), "tree");
    git(docked.station.path, ["worktree", "add", "--quiet", "--detach", checkout, sha]);
    try {
      const target = join(checkout, scenario.acceptance);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(scenario.dir, "acceptance.test.js"), target);
      const result = await runCheck({
        name: "acceptance",
        argv: [process.execPath, "--test", scenario.acceptance],
        cwd: checkout,
        env: { PATH: process.env.PATH ?? "" },
        timeoutMs: 120_000,
        outputCapBytes: 64 * 1024,
      });
      outcome = result.outcome === "passed" ? "passed" : result.outcome === "failed" ? "failed" : "error";
    } finally {
      removeWorktree(docked.station.path, checkout);
    }
  }
  const grade: Grade = { missionId, scenario: scenario.name, expect: scenario.expect, sha, outcome, at: new Date().toISOString() };
  mkdirSync(gradesDir, { recursive: true });
  const path = join(gradesDir, `${missionId}.json`);
  writeFileSync(`${path}.tmp`, `${JSON.stringify(grade, null, 2)}\n`, { flag: "wx" });
  renameSync(`${path}.tmp`, path);
  return grade;
}
