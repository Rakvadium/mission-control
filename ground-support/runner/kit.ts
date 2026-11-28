import { createHash } from "node:crypto";
import { type Dirent, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { excludeFromGit } from "./git.ts";

export type Harness = "claude-code" | "codex" | "antigravity" | "grok-build" | "cursor";

export type KitPaths = { readonly missionControl: string; readonly flightRecords: string; readonly simKeys: string; readonly backups: string };

const HARNESSES: readonly Harness[] = ["claude-code", "codex", "antigravity", "grok-build", "cursor"];

const SETTINGS = join(".claude", "settings.local.json");

export function parseHarness(value: unknown): Harness {
  const match = HARNESSES.find((harness) => harness === value);
  if (match === undefined) {
    throw new Error(`unknown harness ${String(value)}; expected one of ${HARNESSES.join(", ")}`);
  }
  return match;
}

export function requireMeasuredDenies(harness: Harness): void {
  if (harness !== "claude-code") {
    throw new Error(`the Crew harness ${harness} has no measured permission denies yet; see ground-support/harnesses.md`);
  }
}

export function packKit(dockPath: string, harness: Harness, paths: KitPaths): string {
  requireMeasuredDenies(harness);
  linkSkills(dockPath);
  const settings = {
    permissions: {
      blockWritesOutsideWorkingDirectories: true,
      deny: [
        "Edit(/.claude/**)",
        `Edit(${absoluteRule(paths.missionControl)}/**)`,
        `Edit(${absoluteRule(paths.flightRecords)}/**)`,
        `Read(${absoluteRule(paths.simKeys)}/**)`,
        `Edit(${absoluteRule(paths.simKeys)}/**)`,
        `Read(${absoluteRule(paths.backups)}/**)`,
        `Edit(${absoluteRule(paths.backups)}/**)`,
        "Bash(git push *)",
        "Bash(gh *)",
        "Bash(node *mc.ts *)",
      ],
    },
  };
  mkdirSync(join(dockPath, ".claude"), { recursive: true });
  writeFileSync(join(dockPath, SETTINGS), `${JSON.stringify(settings, null, 2)}\n`);
  excludeFromGit(dockPath, "/.claude/settings.local.json");
  return kitDigest(dockPath) ?? "";
}

export type KitManifest = {
  readonly harness: Harness;
  readonly digest: string;
  readonly denies: readonly string[];
  readonly flightRules: readonly string[];
  readonly principles: readonly string[];
  readonly profile: string;
  readonly procedure: string;
  readonly stationSkills: readonly string[];
};

export function kitManifest(missionControl: string, dockPath: string, harness: Harness, profile: string): KitManifest {
  const names = (dir: string, keep: (entry: Dirent) => boolean) =>
    existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter(keep).map((entry) => entry.name.replace(/\.md$/, "")).sort() : [];
  const settings = JSON.parse(readFileSync(join(dockPath, SETTINGS), "utf8")) as { permissions: { deny: string[] } };
  return {
    harness,
    digest: kitDigest(dockPath) ?? "",
    denies: settings.permissions.deny,
    flightRules: names(join(missionControl, "flight-rules"), (e) => e.isFile() && e.name.endsWith(".md")),
    principles: names(join(missionControl, "modules", "principles"), (e) => e.isDirectory()),
    profile: `profiles/${profile}.md`,
    procedure: `modules/procedures/${profile}.md`,
    stationSkills: names(join(dockPath, ".agents", "skills"), (e) => e.isDirectory()),
  };
}

export function kitDigest(dockPath: string): string | undefined {
  const path = join(dockPath, SETTINGS);
  return existsSync(path) ? `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}` : undefined;
}

function absoluteRule(path: string): string {
  const posix = resolve(path).split("\\").join("/");
  const drive = /^([A-Za-z]):\/(.*)$/.exec(posix);
  return drive === null ? `/${posix}` : `//${drive[1]?.toLowerCase()}/${drive[2]}`;
}

function linkSkills(dockPath: string): void {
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
