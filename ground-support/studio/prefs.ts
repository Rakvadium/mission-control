import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { ItemError } from "./items.ts";
import { MISSION_ID } from "./skyport.ts";

export const ROCKET_COLORS: readonly string[] = ["#ffd25e", "#ffb37a", "#7fd6ff", "#9ff0c8", "#c9b6ff", "#ffe28a", "#ff9fd0", "#8fe1ff", "#b9f58e", "#ffd0a8", "#d5b3ff", "#ffc2e2"];

export type Prefs = { readonly rockets: Readonly<Record<string, string>> };

export function readPrefs(file: string): Prefs {
  if (!existsSync(file)) return { rockets: {} };
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    const rockets = typeof raw === "object" && raw !== null ? (raw as { rockets?: unknown }).rockets : undefined;
    if (typeof rockets === "object" && rockets !== null && !Array.isArray(rockets)) {
      return { rockets: Object.fromEntries(Object.entries(rockets).filter(([id, color]) => MISSION_ID.test(id) && typeof color === "string" && ROCKET_COLORS.includes(color))) };
    }
  } catch {}
  return { rockets: {} };
}

export function setRocketColor(file: string, input: unknown): { missionId: string; color: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new ItemError("expected an object with missionId and color");
  const { missionId, color } = input as Record<string, unknown>;
  if (typeof missionId !== "string" || !MISSION_ID.test(missionId)) throw new ItemError("a mission id is lowercase letters, digits and hyphens, at most 40");
  if (typeof color !== "string" || !ROCKET_COLORS.includes(color)) throw new ItemError(`${typeof color === "string" && color ? color : "(none)"} isn't one of the Skyport's rocket colours`);
  const prefs = readPrefs(file);
  writeFileSync(`${file}.tmp`, `${JSON.stringify({ ...prefs, rockets: { ...prefs.rockets, [missionId]: color } }, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  return { missionId, color };
}
