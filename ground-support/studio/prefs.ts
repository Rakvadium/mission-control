import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { ItemError } from "./items.ts";
import { PROPOSAL_ID, PROPOSAL_STATES, type ProposalState } from "./proposals.ts";
import { MISSION_ID } from "./skyport.ts";

export const ROCKET_COLORS: readonly string[] = ["#ffd25e", "#ffb37a", "#7fd6ff", "#9ff0c8", "#c9b6ff", "#ffe28a", "#ff9fd0", "#8fe1ff", "#b9f58e", "#ffd0a8", "#d5b3ff", "#ffc2e2"];

export type Prefs = { readonly rockets: Readonly<Record<string, string>>; readonly proposals: Readonly<Record<string, ProposalState>> };

const isState = (state: unknown): state is ProposalState => PROPOSAL_STATES.includes(state as ProposalState);

const kept = <T>(value: unknown, keep: (key: string, item: unknown) => boolean): Record<string, T> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (Object.fromEntries(Object.entries(value).filter(([key, item]) => keep(key, item))) as Record<string, T>) : {};

export function readPrefs(file: string): Prefs {
  if (!existsSync(file)) return { rockets: {}, proposals: {} };
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    const { rockets, proposals } = (typeof raw === "object" && raw !== null ? raw : {}) as { rockets?: unknown; proposals?: unknown };
    return {
      rockets: kept(rockets, (id, color) => MISSION_ID.test(id) && typeof color === "string" && ROCKET_COLORS.includes(color)),
      proposals: kept(proposals, (id, state) => PROPOSAL_ID.test(id) && isState(state)),
    };
  } catch {}
  return { rockets: {}, proposals: {} };
}

function writePrefs(file: string, prefs: Prefs): void {
  writeFileSync(`${file}.tmp`, `${JSON.stringify(prefs, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

export function setRocketColor(file: string, input: unknown): { missionId: string; color: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new ItemError("expected an object with missionId and color");
  const { missionId, color } = input as Record<string, unknown>;
  if (typeof missionId !== "string" || !MISSION_ID.test(missionId)) throw new ItemError("a mission id is lowercase letters, digits and hyphens, at most 40");
  if (typeof color !== "string" || !ROCKET_COLORS.includes(color)) throw new ItemError(`${typeof color === "string" && color ? color : "(none)"} isn't one of the Skyport's rocket colours`);
  const prefs = readPrefs(file);
  writePrefs(file, { ...prefs, rockets: { ...prefs.rockets, [missionId]: color } });
  return { missionId, color };
}

export function setProposalState(file: string, input: unknown): { id: string; state: ProposalState } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new ItemError("expected an object with id and state");
  const { id, state } = input as Record<string, unknown>;
  if (typeof id !== "string" || !PROPOSAL_ID.test(id)) throw new ItemError("a proposal id is 12 lowercase hex digits");
  if (!isState(state)) throw new ItemError(`${typeof state === "string" && state ? state : "(none)"} isn't a proposal state: ${PROPOSAL_STATES.join(", ")}`);
  const prefs = readPrefs(file);
  writePrefs(file, { ...prefs, proposals: { ...prefs.proposals, [id]: state } });
  return { id, state };
}
