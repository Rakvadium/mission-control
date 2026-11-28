import { createHash } from "node:crypto";
import { type Dirent, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { excludeFromGit, git } from "./git.ts";

export type Harness = "claude-code" | "codex" | "antigravity" | "grok-build" | "cursor";

export type KitPaths = { readonly missionControl: string; readonly flightRecords: string; readonly simKeys: string; readonly backups: string };

export type PackedKit = { readonly digest: string; readonly denies: readonly string[] };

type CrewSettings = { readonly files: Readonly<Record<string, string>>; readonly denies: readonly string[] };

const HARNESSES: readonly Harness[] = ["claude-code", "codex", "antigravity", "grok-build", "cursor"];

const SETTINGS: Readonly<Partial<Record<Harness, readonly string[]>>> = {
  "claude-code": [".claude/settings.local.json"],
  "grok-build": [".claude/settings.local.json"],
  cursor: [".cursor/cli.json"],
  codex: [".codex/config.toml", ".codex/rules/crew.rules"],
};

export function parseHarness(value: unknown): Harness {
  const match = HARNESSES.find((harness) => harness === value);
  if (match === undefined) {
    throw new Error(`unknown harness ${String(value)}; expected one of ${HARNESSES.join(", ")}`);
  }
  return match;
}

export function requireMeasuredDenies(harness: Harness): void {
  if (SETTINGS[harness] === undefined) {
    throw unmeasured(harness);
  }
}

export function packKit(dockPath: string, harness: Harness, paths: KitPaths): PackedKit {
  requireMeasuredDenies(harness);
  if (harness === "claude-code") {
    linkSkills(dockPath);
  }
  const settings = crewSettings(dockPath, harness, paths);
  for (const [file, text] of Object.entries(settings.files)) {
    mkdirSync(dirname(join(dockPath, file)), { recursive: true });
    writeFileSync(join(dockPath, file), text);
    excludeFromGit(dockPath, `/${file}`);
  }
  return { digest: kitDigest(dockPath, harness) ?? "", denies: settings.denies };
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

export function kitManifest(missionControl: string, dockPath: string, harness: Harness, profile: string, kit: PackedKit): KitManifest {
  const names = (dir: string, keep: (entry: Dirent) => boolean) =>
    existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter(keep).map((entry) => entry.name.replace(/\.md$/, "")).sort() : [];
  return {
    harness,
    digest: kit.digest,
    denies: kit.denies,
    flightRules: names(join(missionControl, "flight-rules"), (e) => e.isFile() && e.name.endsWith(".md")),
    principles: names(join(missionControl, "modules", "principles"), (e) => e.isDirectory()),
    profile: `profiles/${profile}.md`,
    procedure: `modules/procedures/${profile}.md`,
    stationSkills: names(join(dockPath, ".agents", "skills"), (e) => e.isDirectory()),
  };
}

export function kitDigest(dockPath: string, harness: Harness): string | undefined {
  const files = (SETTINGS[harness] ?? []).map((file) => join(dockPath, file));
  if (files.length === 0 || !files.every((file) => existsSync(file))) {
    return undefined;
  }
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(readFileSync(file));
  }
  return `sha256:${hash.digest("hex")}`;
}

function crewSettings(dockPath: string, harness: Harness, paths: KitPaths): CrewSettings {
  const json = (settings: unknown) => `${JSON.stringify(settings, null, 2)}\n`;
  const protectedPaths = [paths.missionControl, paths.flightRecords];
  const secretPaths = [paths.simKeys, paths.backups];
  switch (harness) {
    case "claude-code": {
      const deny = [
        "Edit(/.claude/**)",
        ...protectedPaths.map((path) => `Edit(${absoluteRule(path)}/**)`),
        ...secretPaths.flatMap((path) => [`Read(${absoluteRule(path)}/**)`, `Edit(${absoluteRule(path)}/**)`]),
        "Bash(git push *)",
        "Bash(gh *)",
        "Bash(node *mc.ts *)",
      ];
      return { files: { ".claude/settings.local.json": json({ permissions: { blockWritesOutsideWorkingDirectories: true, deny } }) }, denies: deny };
    }
    case "grok-build": {
      const deny = [
        "Edit(./.claude/**)",
        "Edit(./.grok/**)",
        ...protectedPaths.map((path) => `Edit(${posixPath(path)}/**)`),
        ...secretPaths.flatMap((path) => [`Read(${posixPath(path)}/**)`, `Edit(${posixPath(path)}/**)`]),
        "Bash(git push *)",
        "Bash(gh *)",
        "Bash(node *mc.ts *)",
      ];
      return { files: { ".claude/settings.local.json": json({ permissions: { deny } }) }, denies: deny };
    }
    case "cursor": {
      const under = (tool: string, path: string) => [...new Set([`${tool}(${resolve(path)})`, `${tool}(${resolve(path)}${sep}*)`, `${tool}(${posixPath(path)}/*)`])];
      const deny = [
        ...[...protectedPaths, ...secretPaths].flatMap((path) => under("Write", path)),
        ...secretPaths.flatMap((path) => under("Read", path)),
        ...new Set([`Write(*${sep}.cursor${sep}*)`, "Write(*/.cursor/*)"]),
        "Shell(git push)",
        "Shell(gh)",
        "Shell(*:*mc.ts*)",
      ];
      return { files: { ".cursor/cli.json": json({ permissions: { allow: [], deny } }) }, denies: deny };
    }
    case "codex": {
      const gitDir = resolve(dockPath, git(dockPath, ["rev-parse", "--git-dir"]));
      const commonDir = resolve(dockPath, git(dockPath, ["rev-parse", "--git-common-dir"]));
      const key = (path: string) => JSON.stringify(resolve(path));
      const filesystem = [
        `":tmpdir" = "read"`,
        ...protectedPaths.map((path) => `${key(path)} = "read"`),
        ...secretPaths.map((path) => `${key(path)} = "deny"`),
        `${key(commonDir)} = "write"`,
        `${key(gitDir)} = "write"`,
        `${key(join(commonDir, "hooks"))} = "read"`,
        `${key(join(commonDir, "config"))} = "read"`,
      ];
      const mcTs = [...new Set([join(resolve(paths.missionControl), "ground-support", "runner", "mc.ts"), `${posixPath(paths.missionControl)}/ground-support/runner/mc.ts`])];
      const rules = [
        `prefix_rule(pattern = ["git", "push"], decision = "forbidden")`,
        `prefix_rule(pattern = [["gh", "gh.exe"]], decision = "forbidden")`,
        `prefix_rule(pattern = [["node", "node.exe"], ${JSON.stringify(mcTs)}], decision = "forbidden")`,
      ];
      const config = [
        `default_permissions = "crew"`,
        "",
        "[windows]",
        `sandbox = "mxc"`,
        "",
        "[permissions]",
        "",
        "[permissions.crew]",
        `extends = ":workspace"`,
        "",
        "[permissions.crew.filesystem]",
        ...filesystem,
        "",
        `[permissions.crew.filesystem.":workspace_roots"]`,
        `".git" = "read"`,
        `".codex" = "read"`,
        `".agents" = "read"`,
        "",
      ];
      return { files: { ".codex/config.toml": config.join("\n"), ".codex/rules/crew.rules": `${rules.join("\n")}\n` }, denies: [...filesystem, ...rules] };
    }
    default:
      throw unmeasured(harness);
  }
}

function unmeasured(harness: Harness): Error {
  return new Error(`the Crew harness ${harness} has no measured permission denies yet; see ground-support/harnesses.md`);
}

function posixPath(path: string): string {
  return resolve(path).split("\\").join("/");
}

function absoluteRule(path: string): string {
  const posix = posixPath(path);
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
