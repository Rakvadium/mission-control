import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Step } from "./verify.ts";

export type Station = {
  readonly name: string;
  readonly repository: string;
  readonly path: string;
  readonly baseBranch: string;
  readonly env: readonly string[];
  readonly setup: readonly Step[];
  readonly checks: readonly Step[];
};

const DEFAULT_OUTPUT_CAP = 1024 * 1024;

export function readStation(catalogDir: string, name: string): Station {
  const file = join(catalogDir, `${name}.md`);
  const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const block = /```json\n([\s\S]*?)\n```/.exec(text)?.[1];
  if (block === undefined) {
    throw new Error(`${file} has no json block for the runner`);
  }
  const raw = JSON.parse(block) as Record<string, unknown>;
  return {
    name,
    repository: text_(raw, "repository", file),
    path: text_(raw, "path", file),
    baseBranch: text_(raw, "baseBranch", file),
    env: list(raw, "env", file).map((value) => (typeof value === "string" ? value : fail(file, "env"))),
    setup: list(raw, "setup", file).map((value) => step(value, file)),
    checks: list(raw, "checks", file).map((value) => step(value, file)),
  };
}

function step(value: unknown, file: string): Step {
  const raw = value as Record<string, unknown>;
  const argv = raw.argv;
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((part) => typeof part === "string")) {
    return fail(file, "argv");
  }
  if (typeof raw.timeoutMs !== "number") {
    return fail(file, "timeoutMs");
  }
  return {
    name: text_(raw, "name", file),
    argv: argv as [string, ...string[]],
    timeoutMs: raw.timeoutMs,
    outputCapBytes: typeof raw.outputCapBytes === "number" ? raw.outputCapBytes : DEFAULT_OUTPUT_CAP,
  };
}

function text_(raw: Record<string, unknown>, key: string, file: string): string {
  const value = raw[key];
  return typeof value === "string" && value !== "" ? value : fail(file, key);
}

function list(raw: Record<string, unknown>, key: string, file: string): unknown[] {
  const value = raw[key] ?? [];
  return Array.isArray(value) ? value : fail(file, key);
}

function fail(file: string, key: string): never {
  throw new Error(`${file}: "${key}" is missing or has the wrong type`);
}
