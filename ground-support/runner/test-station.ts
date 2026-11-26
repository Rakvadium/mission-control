import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkEnvironment } from "./environment.ts";

export type FakeGh = { readonly env: Record<string, string>; readonly calls: () => string[][] };

export function fakeGh(behavior: string = ""): FakeGh {
  const dir = mkdtempSync(join(tmpdir(), "fake-gh-"));
  const log = join(dir, "calls.jsonl");
  const script = join(dir, "fake-gh.cjs");
  writeFileSync(
    script,
    `const fs=require("fs");const a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+"\\n");${behavior}`,
  );
  if (process.platform === "win32") {
    writeFileSync(join(dir, "gh.cmd"), `@"${process.execPath}" "${script}" %*\r\n`);
  } else {
    writeFileSync(join(dir, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(join(dir, "gh"), 0o755);
  }
  const env = checkEnvironment(process.env, []);
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  env[pathKey] = `${dir}${process.platform === "win32" ? ";" : ":"}${env[pathKey] ?? ""}`;
  return {
    env,
    calls: () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as string[])
        : [],
  };
}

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
