import { execFileSync } from "node:child_process";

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
