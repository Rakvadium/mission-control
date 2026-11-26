import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export type DockRequest = {
  readonly missionId: string;
  readonly station: string;
  readonly stationPath: string;
  readonly baseBranch: string;
  readonly docksRoot: string;
};

export type Dock = {
  readonly missionId: string;
  readonly station: string;
  readonly stationPath: string;
  readonly path: string;
  readonly branch: string;
  readonly baseSha: string;
};

export class DockRefused extends Error {}

const MISSION_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MISSION_DIR = ".mission/";

export function createDock(request: DockRequest): Dock {
  if (!MISSION_ID.test(request.missionId)) {
    throw new DockRefused(`invalid mission id: ${request.missionId}`);
  }
  if (!MISSION_ID.test(request.station)) {
    throw new DockRefused(`invalid station name: ${request.station}`);
  }
  mkdirSync(request.docksRoot, { recursive: true });
  acquireLock(lockPath(request.docksRoot, request.station), request.missionId);

  const path = resolve(request.docksRoot, `${request.station}-${request.missionId}`);
  const branch = `mission/${request.missionId}`;
  const existing = worktreeAt(request.stationPath, path);
  if (existing !== undefined) {
    if (existing.branch !== `refs/heads/${branch}`) {
      throw new DockRefused(`${path} is a worktree on ${existing.branch}, not ${branch}`);
    }
    return {
      missionId: request.missionId,
      station: request.station,
      stationPath: request.stationPath,
      path,
      branch,
      baseSha: git(request.stationPath, ["merge-base", branch, `origin/${request.baseBranch}`]),
    };
  }

  git(request.stationPath, ["fetch", "--quiet", "origin", request.baseBranch]);
  const baseSha = git(request.stationPath, ["rev-parse", `origin/${request.baseBranch}^{commit}`]);
  git(request.stationPath, ["worktree", "add", "--quiet", "-b", branch, path, baseSha]);
  excludeMissionDir(request.stationPath);
  return { missionId: request.missionId, station: request.station, stationPath: request.stationPath, path, branch, baseSha };
}

export function removeDock(dock: Dock, docksRoot: string): void {
  if (worktreeAt(dock.stationPath, dock.path) !== undefined) {
    git(dock.stationPath, ["worktree", "remove", "--force", dock.path]);
  }
  const lock = lockPath(docksRoot, dock.station);
  if (existsSync(lock) && readLock(lock) === dock.missionId) {
    rmSync(lock);
  }
}

function lockPath(docksRoot: string, station: string): string {
  return join(docksRoot, `${station}.lock`);
}

function acquireLock(path: string, missionId: string): void {
  try {
    writeFileSync(path, JSON.stringify({ missionId }), { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
    const holder = readLock(path);
    if (holder !== missionId) {
      throw new DockRefused(`station is locked by mission ${holder}`);
    }
  }
}

function readLock(path: string): string {
  return (JSON.parse(readFileSync(path, "utf8")) as { missionId: string }).missionId;
}

function worktreeAt(stationPath: string, path: string): { branch: string } | undefined {
  const records = git(stationPath, ["worktree", "list", "--porcelain", "-z"]).split("\0\0");
  for (const record of records) {
    const fields = new Map(
      record
        .split("\0")
        .filter(Boolean)
        .map((field) => {
          const space = field.indexOf(" ");
          return space === -1 ? [field, ""] : [field.slice(0, space), field.slice(space + 1)];
        }),
    );
    const worktree = fields.get("worktree");
    if (worktree !== undefined && samePath(worktree, path)) {
      return { branch: fields.get("branch") ?? "detached" };
    }
  }
  return undefined;
}

function samePath(a: string, b: string): boolean {
  const normalize = (p: string): string => {
    const canonical = existsSync(p) ? realpathSync.native(p) : resolve(p);
    return process.platform === "win32" ? canonical.toLowerCase() : canonical;
  };
  return normalize(a) === normalize(b);
}

function excludeMissionDir(stationPath: string): void {
  const commonDir = resolve(stationPath, git(stationPath, ["rev-parse", "--git-common-dir"]));
  const exclude = join(commonDir, "info", "exclude");
  mkdirSync(join(commonDir, "info"), { recursive: true });
  const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (!current.split(/\r?\n/).includes(MISSION_DIR)) {
    appendFileSync(exclude, `${current === "" || current.endsWith("\n") ? "" : "\n"}${MISSION_DIR}\n`);
  }
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
