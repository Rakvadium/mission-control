import { existsSync, lstatSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { excludeFromGit } from "./git.ts";

export type Harness = "claude-code" | "codex" | "antigravity" | "grok-build" | "cursor";

const HARNESSES: readonly Harness[] = ["claude-code", "codex", "antigravity", "grok-build", "cursor"];

export function parseHarness(value: unknown): Harness {
  const match = HARNESSES.find((harness) => harness === value);
  if (match === undefined) {
    throw new Error(`unknown harness ${String(value)}; expected one of ${HARNESSES.join(", ")}`);
  }
  return match;
}

export function packKit(dockPath: string, harness: Harness): void {
  if (harness !== "claude-code") {
    return;
  }
  const skills = join(dockPath, ".agents", "skills");
  const link = join(dockPath, ".claude", "skills");
  if (!existsSync(skills) || occupied(link)) {
    return;
  }
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(process.platform === "win32" ? skills : relative(dirname(link), skills), link, "junction");
  excludeFromGit(dockPath, "/.claude/skills");
}

function occupied(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}
