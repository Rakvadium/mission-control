import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MISSION_ID } from "./skyport.ts";

export const PROPOSAL_STATES = ["open", "accepted", "dismissed", "done"] as const;
export type ProposalState = (typeof PROPOSAL_STATES)[number];
export const PROPOSAL_ID = /^[0-9a-f]{12}$/;

export type ProposalKind = "station-module" | "sample-return";
export type Proposal = { readonly id: string; readonly missionId: string; readonly station: string; readonly kind: ProposalKind; readonly text: string; readonly state: ProposalState };

const KIND_PREFIX = /^(station module proposal|sample return)s?\s*(\([^)]*\))?\s*:\s*/i;
const NONE_CLAUSE = /(station module proposals?|sample returns?)\s*(\([^)]*\))?\s*:\s*none\b[.;,]?/gi;

export function parseProposals(report: string): { kind: ProposalKind; text: string; raw: string }[] {
  const lines = report.split(/\r?\n/);
  const start = lines.findIndex((line) => /^Proposals:/.test(line));
  if (start === -1) return [];
  const field = [lines[start]!.replace(/^Proposals:/, "")];
  for (const line of lines.slice(start + 1)) {
    if (/^```/.test(line) || /^[A-Z][A-Za-z ]*:/.test(line)) break;
    field.push(line);
  }
  const values = field.map((line) => line.trim()).filter(Boolean);
  const items = values.some((line) => line.startsWith("- "))
    ? values.reduce<string[]>((acc, line) => (line.startsWith("- ") || acc.length === 0 ? [...acc, line.replace(/^- /, "")] : [...acc.slice(0, -1), `${acc.at(-1)} ${line}`]), [])
    : [values.join(" ")];
  return items
    .map((item) => item.replace(/\s+/g, " ").trim())
    .map((raw) => ({ raw, clean: raw.replace(NONE_CLAUSE, "").trim() }))
    .map(({ raw, clean }) => ({ kind: /^sample returns?\b/i.test(clean) ? ("sample-return" as const) : ("station-module" as const), text: clean.replace(KIND_PREFIX, ""), raw }))
    .filter(({ text }) => text !== "" && !/^none\.?$/i.test(text));
}

export function proposalBacklog(flightRecordsRoot: string, decisions: Readonly<Record<string, ProposalState>>): Proposal[] {
  if (!existsSync(flightRecordsRoot)) return [];
  return readdirSync(flightRecordsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && MISSION_ID.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .flatMap((missionId) => {
      try {
        const { station } = JSON.parse(readFileSync(join(flightRecordsRoot, missionId, "state.json"), "utf8")) as { station?: unknown };
        if (typeof station !== "string") return [];
        return parseProposals(readFileSync(join(flightRecordsRoot, missionId, "mission", "mission-report.md"), "utf8")).map(({ kind, text, raw }) => {
          const id = createHash("sha1").update(`${missionId}\n${raw}`).digest("hex").slice(0, 12);
          return { id, missionId, station, kind, text, state: decisions[id] ?? "open" };
        });
      } catch {
        return [];
      }
    });
}
