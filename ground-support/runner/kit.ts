import { type Dirent, existsSync, lstatSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { excludeFromGit } from "./git.ts";

export type Harness = "claude-code" | "codex" | "antigravity" | "grok-build" | "cursor" | "muse";

const HARNESSES: readonly Harness[] = ["claude-code", "codex", "antigravity", "grok-build", "cursor", "muse"];

export function parseHarness(value: unknown): Harness {
  const match = HARNESSES.find((harness) => harness === value);
  if (match === undefined) {
    throw new Error(`unknown harness ${String(value)}; expected one of ${HARNESSES.join(", ")}`);
  }
  return match;
}

export function packKit(dockPath: string, harness: Harness): void {
  if (harness === "claude-code") {
    linkSkills(dockPath);
  }
}

export type KitManifest = {
  readonly harness: Harness;
  readonly flightRules: readonly string[];
  readonly principles: readonly string[];
  readonly roles: readonly string[];
  readonly profile: string;
  readonly procedure: string;
  readonly stationSkills: readonly string[];
};

export function kitManifest(missionControl: string, dockPath: string, harness: Harness, profile: string): KitManifest {
  const names = (dir: string, keep: (entry: Dirent) => boolean) =>
    existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter(keep).map((entry) => entry.name.replace(/\.md$/, "")).sort() : [];
  return {
    harness,
    flightRules: names(join(missionControl, "flight-rules"), (e) => e.isFile() && e.name.endsWith(".md")),
    principles: names(join(missionControl, "modules", "principles"), (e) => e.isDirectory()),
    roles: names(join(missionControl, "modules", "roles"), (e) => e.isFile() && e.name.endsWith(".md")),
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
    `Roles: ${join(missionControl, "modules", "roles")}`,
    `Crew Roster: ${join(missionControl, "ground-support", "crew-roster.json")}`,
    `Flight Rules: ${join(missionControl, "flight-rules")}`,
    `Pre-launch packet template: ${join(missionControl, "templates", "pre-launch-packet.md")}`,
    `Mission Control: ${missionControl}`,
  ];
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
