import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export function sh(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function commit(repo: string, file: string, content: string = file): string {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), content);
  sh(repo, "add", file);
  sh(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", file);
  return sh(repo, "rev-parse", "HEAD");
}

export function makeStation(seedFiles: Readonly<Record<string, string>> = { "a.txt": "a" }): {
  root: string;
  origin: string;
  stationPath: string;
} {
  const root = mkdtempSync(join(tmpdir(), "runner-station-"));
  const origin = join(root, "origin");
  const seed = join(root, "seed");
  const stationPath = join(root, "station");
  mkdirSync(seed);
  sh(seed, "init", "-q", "-b", "main");
  for (const [file, content] of Object.entries(seedFiles)) {
    commit(seed, file, content);
  }
  sh(root, "clone", "-q", "--bare", seed, origin);
  sh(root, "clone", "-q", origin, stationPath);
  return { root, origin, stationPath };
}
