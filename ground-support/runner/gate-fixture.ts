import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CatalogCheck, type Station, UNPINNED_PROFILE } from "./catalog.ts";
import { createDock } from "./dock.ts";
import { checkEnvironment } from "./environment.ts";
import { fix } from "./fix.ts";
import type { Budget } from "./gate.ts";
import { reproduce } from "./reproduce.ts";
import { approveScope, type ScopeLock } from "./scope-lock.ts";
import { stage } from "./stage.ts";
import { makeStation, sh } from "./test-station.ts";
import type { Step } from "./verify.ts";

export const NAME = "keeps focus";

const WRAPPER = `
const fs = require("fs");
const [mode, file, name] = process.argv.slice(2);
if (fs.existsSync("INFRA.test.txt")) process.exit(12);
if (fs.existsSync("needs-setup.txt") && !fs.existsSync("node_modules/ready")) process.exit(12);
if (!fs.existsSync(file) || !fs.readFileSync(file, "utf8").includes(name)) process.exit(11);
if (mode === "except") process.exit(fs.existsSync("src/other-broken.txt") || fs.existsSync("tests/stale.test.txt") ? 10 : 0);
const content = fs.readFileSync(file, "utf8");
if (content.includes("ALWAYS-PASS")) process.exit(0);
process.exit(fs.existsSync(content.includes("STRICT") ? "src/strict-fixed.txt" : "src/fixed.txt") ? 0 : 10);
`;

export const node = (script: string, timeoutMs = 20_000): Pick<Step, "argv" | "timeoutMs" | "outputCapBytes"> => ({
  argv: [process.execPath, "-e", script],
  timeoutMs,
  outputCapBytes: 4096,
});

export function gateStation(seed: Record<string, string> = {}, extra: { setup?: Step[]; checks?: CatalogCheck[]; budget?: Budget } = {}) {
  const { root, stationPath, origin } = makeStation({ ".gitignore": "node_modules/\n", "src/app.txt": "app", ...seed });
  const tools = join(root, "tools");
  mkdirSync(tools);
  writeFileSync(join(tools, "wrapper.cjs"), WRAPPER);
  const station: Station = {
    name: "site",
    repository: "o/site",
    path: stationPath,
    baseBranch: "main",
    env: [],
    testPaths: ["**/*.test.txt"],
    protectedPaths: [],
    setup: extra.setup ?? [],
    checks: [
      { name: "tests", ...node(""), cases: [process.execPath, join(tools, "wrapper.cjs")] },
      { name: "lint", ...node("const fs = require('fs'); process.exit(fs.existsSync('src/lint-broken.txt') || fs.existsSync('tests/lint-broken.test.txt') ? 1 : 0)") },
      ...(extra.checks ?? []),
    ],
    sim: false,
  };
  const docksRoot = join(root, "docks");
  const dock = createDock({ missionId: "m-1", station: "site", stationPath, baseBranch: "main", docksRoot });
  const evidenceRoot = join(root, "flight-records");
  const recordsDir = join(evidenceRoot, "m-1");
  const common = { missionId: "m-1", recordsDir, station, dockPath: dock.path, env: checkEnvironment(process.env, []), scratchRoot: join(root, "scratch"), budget: extra.budget ?? UNPINNED_PROFILE };
  const approve = (allowedFiles: string[] = ["**"], baseSha = sh(dock.path, "merge-base", "HEAD", "origin/main")) =>
    approveScope(recordsDir, { briefDigest: "sha256:b", baseSha, allowedFiles });
  const run = (lock: ScopeLock, target = { check: "tests", file: "tests/bug.test.txt", name: NAME }) => reproduce({ ...common, lock, target });
  const runFix = (lock: ScopeLock) => fix({ ...common, lock, evidenceRoot });
  const runStage = (lock: ScopeLock) => stage({ ...common, lock });
  const approvePlan = (stages: number, packet = "Flight Plan: the Stages") => {
    mkdirSync(join(dock.path, ".mission"), { recursive: true });
    writeFileSync(join(dock.path, ".mission", "pre-launch-packet.md"), packet);
    const packetDigest = `sha256:${createHash("sha256").update(packet).digest("hex")}`;
    return approveScope(recordsDir, { briefDigest: "sha256:b", baseSha: sh(dock.path, "merge-base", "HEAD", "origin/main"), allowedFiles: ["**"], flightPlan: { stages, packetDigest } });
  };
  return { root, origin, dock, recordsDir, stationPath, approve, approvePlan, run, runFix, runStage };
}
