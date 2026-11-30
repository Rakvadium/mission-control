import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { type Dock, removeDock } from "./dock.ts";
import type { Forge } from "./forge.ts";
import { git } from "./git.ts";
import { readLandRecord } from "./land.ts";
import { appendEntry, type LogPaths } from "./mission-log.ts";
import { runCheck } from "./run-check.ts";

export type Exit = "landed" | "discard" | "scrub";

export type RecoverRequest = {
  readonly dock: Dock;
  readonly docksRoot: string;
  readonly flightRecordsRoot: string;
  readonly log: LogPaths;
  readonly exit: Exit;
  readonly forge: Pick<Forge, "closePullRequest" | "deleteRemoteBranch">;
  readonly pullRequest?: number;
};

export class RecoveryRefused extends Error {}

const REPORT = "mission-report.md";

export async function recover(request: RecoverRequest): Promise<{ readonly archive: string; readonly backup?: string }> {
  const missionDir = join(request.dock.path, ".mission");
  const archive = join(request.flightRecordsRoot, request.dock.missionId, "mission");
  if (request.exit === "landed" && readLandRecord(join(request.flightRecordsRoot, request.dock.missionId)) === undefined) {
    throw new RecoveryRefused(`mission ${request.dock.missionId} has no recorded Land; recover landed needs one from mc land`);
  }

  if (existsSync(missionDir)) {
    if (!existsSync(join(missionDir, REPORT))) {
      throw new RecoveryRefused(`no ${REPORT} in ${missionDir}; write the Mission Report before Recovery`);
    }
    appendEntry(request.log, request.dock.missionId, "recovery", { exit: request.exit });
    mkdirSync(archive, { recursive: true });
    cpSync(missionDir, archive, { recursive: true, force: true });
    const expected = fingerprint(missionDir);
    const actual = fingerprint(archive);
    if (JSON.stringify(sorted(expected)) !== JSON.stringify(sorted(actual))) {
      throw new RecoveryRefused(`the archive at ${archive} does not match the Dock's records; the Dock was kept`);
    }
  } else if (!existsSync(join(archive, REPORT))) {
    throw new RecoveryRefused(`the Dock's records are gone and ${archive} has no Mission Report`);
  }

  if (request.exit !== "landed") {
    if (request.pullRequest !== undefined) {
      await request.forge.closePullRequest(request.pullRequest);
    }
    await request.forge.deleteRemoteBranch(request.dock.branch);
  }
  removeDock(request.dock, request.docksRoot);
  if (request.exit !== "landed" && branchExists(request.dock)) {
    git(request.dock.stationPath, ["branch", "-D", request.dock.branch]);
  }
  const backup = await backUpRecords(request.flightRecordsRoot, `Recover ${request.dock.missionId} (${request.exit})`);
  return backup === undefined ? { archive } : { archive, backup };
}

const RUNNER_COMMIT = ["-c", "user.name=Mission Control runner", "-c", "user.email=runner@mission-control.invalid", "-c", "commit.gpgsign=false"];

async function backUpRecords(root: string, message: string): Promise<string | undefined> {
  if (!existsSync(join(root, ".git"))) {
    return undefined;
  }
  try {
    const remotes = git(root, ["remote"]).split(/\r?\n/).filter(Boolean);
    if (remotes.length === 0) {
      return undefined;
    }
    git(root, ["add", "-A"]);
    if (git(root, ["diff", "--cached", "--name-only"]) !== "") {
      git(root, [...RUNNER_COMMIT, "commit", "--no-verify", "-q", "-m", message]);
    }
    const remote = trackedRemote(root, remotes) ?? (remotes.includes("origin") ? "origin" : (remotes[0] ?? ""));
    const result = await runCheck({
      name: "git push",
      argv: ["git", "push", "--no-verify", "-u", remote, "HEAD"],
      cwd: root,
      env: quietEnv(),
      timeoutMs: 120_000,
      outputCapBytes: 64 * 1024,
    });
    if (result.outcome !== "passed") {
      const detail =
        result.outcome === "not-started"
          ? result.reason
          : result.outcome === "timed-out"
            ? "timed out"
            : headline(result.output.stderr) || headline(result.output.stdout) || `git push exited with ${result.exitCode ?? result.signal}`;
      return `Flight Records were not pushed: ${detail}`;
    }
    return `pushed Flight Records at ${git(root, ["rev-parse", "--short", "HEAD"])}`;
  } catch (error) {
    return `Flight Records were not pushed: ${headline(String((error as { stderr?: unknown }).stderr ?? "")) || (error as Error).message}`;
  }
}

function trackedRemote(root: string, remotes: readonly string[]): string | undefined {
  const branch = git(root, ["branch", "--show-current"]);
  const tracked = branch === "" ? "" : git(root, ["config", "--default", "", `branch.${branch}.remote`]);
  return remotes.includes(tracked) ? tracked : undefined;
}

function quietEnv(): Record<string, string> {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  return {
    ...env,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    SSH_ASKPASS_REQUIRE: "never",
  };
}

function headline(stderr: string): string {
  const lines = stderr.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("hint:"));
  return lines.find((line) => /^(fatal|error):/.test(line)) ?? lines.at(-1) ?? "";
}

function fingerprint(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else {
        files[relative(root, path).split("\\").join("/")] = hashFile(path);
      }
    }
  };
  walk(root);
  return files;
}

function hashFile(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function sorted(files: Record<string, string>): [string, string][] {
  return Object.entries(files).sort(([a], [b]) => a.localeCompare(b));
}

function branchExists(dock: Dock): boolean {
  return git(dock.stationPath, ["branch", "--list", dock.branch]) !== "";
}
