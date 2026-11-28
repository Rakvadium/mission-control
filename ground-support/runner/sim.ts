import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Station } from "./catalog.ts";
import { gateAttempts } from "./gate.ts";
import { git, removeWorktree } from "./git.ts";
import { runCheck } from "./run-check.ts";

export type Scenario = { readonly name: string; readonly tag: string; readonly acceptance: string; readonly expect: "fix" | "no-fix"; readonly dir: string };

export type Grade = {
  readonly missionId: string;
  readonly scenario: string;
  readonly expect: Scenario["expect"];
  readonly sha: string | undefined;
  readonly outcome: "passed" | "failed" | "no-fix" | "error";
  readonly at: string;
};

export function readScenario(simKeys: string, name: string): Scenario {
  const dir = join(simKeys, name);
  const file = join(dir, "key.json");
  if (!/^[a-z0-9-]+$/.test(name) || !existsSync(file)) {
    throw new Error(`no Sim scenario named ${name} in ${simKeys}`);
  }
  const key = JSON.parse(readFileSync(file, "utf8")) as { tag?: unknown; acceptance?: unknown; expect?: unknown };
  if (typeof key.tag !== "string" || typeof key.acceptance !== "string") {
    throw new Error(`${file} needs a "tag" and an "acceptance" path`);
  }
  const expect = key.expect ?? "fix";
  if (expect !== "fix" && expect !== "no-fix") {
    throw new Error(`${file} has "expect" ${JSON.stringify(expect)}; it takes "fix" or "no-fix"`);
  }
  return { name, tag: key.tag, acceptance: key.acceptance, expect, dir };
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

export async function gradeMission(
  station: Station | undefined,
  scenario: Scenario,
  missionId: string,
  recordsDir: string,
  scratchRoot: string,
  gradesDir: string,
): Promise<Grade> {
  if (station !== undefined && !station.sim) {
    throw new Error(`${station.name} isn't a Sim Station, so it has no answer key`);
  }
  const accepted = gateAttempts(recordsDir).filter((attempt) => attempt.gate === "fix" && attempt.verdict === "accepted");
  const sha = accepted.at(-1)?.head;
  let outcome: Grade["outcome"] = scenario.expect === "fix" ? "no-fix" : "passed";
  if (sha !== undefined && scenario.expect === "no-fix") {
    outcome = "failed";
  } else if (sha !== undefined) {
    if (station === undefined) {
      throw new Error(`${missionId} has an accepted Fix but no state.json`);
    }
    mkdirSync(scratchRoot, { recursive: true });
    const checkout = join(mkdtempSync(join(scratchRoot, `${missionId}-grade-`)), "tree");
    git(station.path, ["worktree", "add", "--quiet", "--detach", checkout, sha]);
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
      removeWorktree(station.path, checkout);
    }
  }
  const grade: Grade = { missionId, scenario: scenario.name, expect: scenario.expect, sha, outcome, at: new Date().toISOString() };
  mkdirSync(gradesDir, { recursive: true });
  const path = join(gradesDir, `${missionId}.json`);
  writeFileSync(`${path}.tmp`, `${JSON.stringify(grade, null, 2)}\n`, { flag: "wx" });
  renameSync(`${path}.tmp`, path);
  return grade;
}
