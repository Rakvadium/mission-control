import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { type Dock, removeDock } from "./dock.ts";
import type { Forge } from "./forge.ts";
import { git } from "./git.ts";
import { readLandRecord } from "./land.ts";
import { appendEntry, type LogPaths } from "./mission-log.ts";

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
  const backup = backUpRecords(request.flightRecordsRoot, `Recover ${request.dock.missionId} (${request.exit})`);
  return backup === undefined ? { archive } : { archive, backup };
}

function backUpRecords(root: string, message: string): string | undefined {
  if (!existsSync(join(root, ".git")) || git(root, ["remote"]) === "") {
    return undefined;
  }
  try {
    git(root, ["add", "-A"]);
    if (git(root, ["status", "--porcelain"]) !== "") {
      git(root, ["commit", "-m", message]);
    }
    git(root, ["push"]);
    return `pushed Flight Records at ${git(root, ["rev-parse", "--short", "HEAD"])}`;
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? "").trim();
    return `Flight Records were not pushed: ${stderr.split(/\r?\n/).at(-1) || (error as Error).message}`;
  }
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
