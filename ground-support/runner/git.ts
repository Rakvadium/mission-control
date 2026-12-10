import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const LONG_PATHS = ["-c", "core.longpaths=true"];

export function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...LONG_PATHS, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function changedPaths(cwd: string): string[] {
  const output = execFileSync("git", [...LONG_PATHS, "status", "--porcelain=v1", "-z", "--untracked-files=all"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const tokens = output.split("\0").filter(Boolean);
  const paths: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    paths.push(token.slice(3));
    if (token[0] === "R" || token[0] === "C") {
      index += 1;
      paths.push(tokens[index] ?? "");
    }
  }
  return paths;
}

export function removeWorktree(stationPath: string, path: string): void {
  const skillsLink = join(path, ".claude", "skills");
  try {
    if (lstatSync(skillsLink).isSymbolicLink()) {
      rmSync(skillsLink, { force: true });
    }
  } catch {
  }
  let gitFailure = "";
  try {
    git(stationPath, ["worktree", "remove", "--force", path]);
  } catch (error) {
    gitFailure = `${(error as Error).message.split("\n")[0]}; `;
  }
  if (!existsSync(path) && gitFailure === "") {
    return;
  }
  try {
    if (existsSync(path)) {
      rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
    }
    git(stationPath, ["worktree", "prune"]);
  } catch (error) {
    throw new Error(`could not remove ${path}: ${gitFailure}${(error as Error).message}`);
  }
  if (existsSync(path) && process.platform === "win32") {
    try {
      execFileSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", "rd", "/s", "/q", path], { stdio: "ignore", windowsHide: true });
      git(stationPath, ["worktree", "prune"]);
    } catch {
    }
  }
  if (existsSync(path)) {
    throw new Error(`could not remove ${path}: directory still exists after cleanup`);
  }
}

export function excludeFromGit(cwd: string, pattern: string): void {
  const commonDir = resolve(cwd, git(cwd, ["rev-parse", "--git-common-dir"]));
  const exclude = join(commonDir, "info", "exclude");
  mkdirSync(join(commonDir, "info"), { recursive: true });
  const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (!current.split(/\r?\n/).includes(pattern)) {
    appendFileSync(exclude, `${current === "" || current.endsWith("\n") ? "" : "\n"}${pattern}\n`);
  }
}
