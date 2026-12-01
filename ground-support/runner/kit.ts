import { createHash } from "node:crypto";
import { type Dirent, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { excludeFromGit, git } from "./git.ts";

export type Harness = "claude-code" | "codex" | "antigravity" | "grok-build" | "cursor";

export type KitPaths = { readonly missionControl: string; readonly flightRecords: string; readonly simKeys: string; readonly backups: string };

export type PackedKit = { readonly digest: string; readonly denies: readonly string[] };

type CrewSettings = { readonly files: Readonly<Record<string, string>>; readonly denies: readonly string[] };

type TrustRecord = {
  readonly file: readonly string[];
  readonly table: string;
  readonly key: string;
  readonly trusted: RegExp;
  readonly folders: (dockPath: string) => readonly string[];
  readonly same: (entry: string, folder: string) => boolean;
};

const TRUST_RECORDS: Readonly<Partial<Record<Harness, TrustRecord>>> = {
  codex: {
    file: [".codex", "config.toml"],
    table: "projects",
    key: "trust_level",
    trusted: /^(?:"trusted"|'trusted')$/,
    folders: (dockPath) => [dockPath, mainCheckout(dockPath)],
    same: (entry, folder) =>
      fullPath(entry) &&
      (process.platform === "win32"
        ? !/[\\/]$|\//.test(entry) && canonical(entry).toLowerCase() === folder.toLowerCase()
        : !/.\/$/.test(entry) && canonical(entry) === folder),
  },
  "grok-build": {
    file: [".grok", "trusted_folders.toml"],
    table: "folders",
    key: "trusted",
    trusted: /^true$/,
    folders: (dockPath) => [mainCheckout(dockPath)],
    same: (entry, folder) => {
      const spelled = (process.platform === "win32" ? entry.split("/").join("\\") : entry).replace(/[\\/]+$/, "");
      const caseOnly = process.platform === "win32" && spelled.toLowerCase() === folder.toLowerCase();
      return fullPath(spelled) && (spelled === folder || (!caseOnly && canonical(spelled) === folder));
    },
  },
};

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
  const settings = crewSettings(dockPath, harness, paths);
  const tracked = Object.keys(settings.files).filter((file) => git(dockPath, ["ls-files", "--", file]) !== "");
  if (tracked.length > 0) {
    throw new Error(`the Station tracks ${tracked.join(", ")}, which the Kit writes for the Crew harness ${harness}; the Station must stop tracking it before a Dock can be packed`);
  }
  if (harness === "claude-code") {
    linkSkills(dockPath);
  }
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

export function crewKickoff(missionControl: string, dockPath: string, missionId: string, profile: string): string[] {
  return [
    `Read ${join(missionControl, "modules", "roles", "crew.md")} before anything else.`,
    `Mission: ${missionId}`,
    `Brief: ${join(dockPath, ".mission", "brief.md")}`,
    `Profile: ${join(missionControl, "profiles", `${profile}.md`)}`,
    `Procedure: ${join(missionControl, "modules", "procedures", `${profile}.md`)}`,
    `Flight Rules: ${join(missionControl, "flight-rules")}`,
    `Pre-launch packet template: ${join(missionControl, "templates", "pre-launch-packet.md")}`,
    `Mission Control: ${missionControl}`,
  ];
}

export function kitDigest(dockPath: string, harness: Harness): string | undefined {
  const files = SETTINGS[harness] ?? [];
  if (files.length === 0 || !files.every((file) => existsSync(join(dockPath, file)))) {
    return undefined;
  }
  const hash = createHash("sha256");
  for (const file of files) {
    const bytes = readFileSync(join(dockPath, file));
    if (files.length > 1) {
      hash.update(`${file}\0${bytes.length}\0`);
    }
    hash.update(bytes);
  }
  return `sha256:${hash.digest("hex")}`;
}

export function requireTrustedDock(dockPath: string, harness: Harness, userHome: string): void {
  const record = TRUST_RECORDS[harness];
  if (record === undefined) {
    return;
  }
  const file = join(userHome, ...record.file);
  const entries = existsSync(file) ? trustedEntries(readFileSync(file, "utf8"), record) : [];
  const folders = [...new Set(record.folders(canonical(dockPath)).map(canonical))];
  if (!entries.some((entry) => folders.some((folder) => record.same(entry, folder)))) {
    throw new Error(`the Crew harness ${harness} doesn't trust ${folders.join(" or ")}, so it would skip the Kit's permission denies in ${dockPath}; trust it in ${file} before the Crew starts`);
  }
}

function trustedEntries(text: string, record: TrustRecord): string[] {
  const header = /^\[\s*([A-Za-z0-9_-]+)\s*\.\s*('[^']*'|"(?:[^"\\]|\\.)*")\s*\]\s*(?:#.*)?$/;
  const assignment = /^([A-Za-z0-9_-]+|"[^"\\]*"|'[^']*')\s*=\s*(.*?)\s*(?:#[^"']*)?$/;
  const tables = new Map<string, string[] | undefined>();
  let current: string[] | undefined;
  let multiline: string | undefined;
  for (const line of text.split(/\r?\n/).map((raw) => raw.trim())) {
    const inside = multiline !== undefined;
    for (const delimiter of ['"""', "'''"]) {
      if ((multiline ?? delimiter) === delimiter && line.split(delimiter).length % 2 === 0) {
        multiline = multiline === undefined ? delimiter : undefined;
      }
    }
    const pair = inside ? null : assignment.exec(line);
    if (current !== undefined && pair !== null && pair[1]?.replace(/^(["'])(.*)\1$/, "$2") === record.key) {
      current.push(pair[2] ?? "");
    }
    if (inside || line.includes('"""') || line.includes("'''")) {
      if (!inside && !/^("""|''')/.test(pair?.[2] ?? "")) {
        return [];
      }
      continue;
    }
    if (line.startsWith("[")) {
      const match = header.exec(line);
      const key = match?.[1] === record.table && match[2] !== undefined ? tomlKey(match[2]) : undefined;
      current = key === undefined || tables.has(key) ? undefined : [];
      if (key !== undefined) {
        tables.set(key, current);
      }
      continue;
    }
  }
  if (multiline !== undefined) {
    return [];
  }
  return [...tables].filter(([, values]) => values?.length === 1 && record.trusted.test(values[0] ?? "")).map(([key]) => key);
}

function tomlKey(quoted: string): string | undefined {
  if (quoted.startsWith("'")) {
    return quoted.slice(1, -1);
  }
  const escapes: Readonly<Record<string, string>> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", e: "\x1b", '"': '"', "\\": "\\" };
  let valid = true;
  const key = quoted.slice(1, -1).replace(/\\(u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|.?)/g, (_, code: string) => {
    const point = code.length > 1 ? Number.parseInt(code.slice(1), 16) : Number.NaN;
    const text = point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : escapes[code];
    valid &&= text !== undefined;
    return text ?? "";
  });
  return valid ? key : undefined;
}

function mainCheckout(dockPath: string): string {
  return dirname(resolve(dockPath, git(dockPath, ["rev-parse", "--git-common-dir"])));
}

function fullPath(path: string): boolean {
  return process.platform === "win32" ? /^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/.test(path) : isAbsolute(path);
}

function canonical(path: string): string {
  return existsSync(path) ? realpathSync.native(path) : resolve(path);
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
        "Edit(~/.grok/**)",
        "Edit(~/.claude/**)",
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
        "Shell(git.exe push)",
        "Shell(gh)",
        "Shell(gh.exe)",
        "Shell(*:*mc.ts*)",
      ];
      return { files: { ".cursor/cli.json": json({ permissions: { allow: [], deny } }) }, denies: deny };
    }
    case "codex": {
      const gitDir = resolve(dockPath, git(dockPath, ["rev-parse", "--git-dir"]));
      const commonDir = resolve(dockPath, git(dockPath, ["rev-parse", "--git-common-dir"]));
      const key = (path: string) => JSON.stringify(canonical(path));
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
        `prefix_rule(pattern = [["git", "git.exe"], "push"], decision = "forbidden")`,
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
