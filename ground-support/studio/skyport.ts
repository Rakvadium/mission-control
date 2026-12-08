import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { jsonBlock, readStation } from "../runner/catalog.ts";
import { type Context, collectStatuses, readMissionLog } from "../runner/cli.ts";
import type { MissionStatus } from "../runner/status.ts";
import { firstParagraph, type Graph, ROSTER } from "./graph.ts";

export type StationEntry = {
  readonly name: string;
  readonly description: string;
  readonly commissioned: boolean;
  readonly commissionedOn: string | null;
  readonly sim: boolean;
  readonly checks: readonly { readonly name: string; readonly argv: readonly string[]; readonly cases: boolean }[];
  readonly testPaths: readonly string[];
  readonly env: readonly string[];
  readonly setup: readonly string[];
  readonly skills: readonly string[];
  readonly system?: string;
  readonly skyport?: Readonly<Record<string, unknown>>;
  readonly problem?: string;
};

export type HomeItem = { readonly id: string; readonly name: string; readonly title: string; readonly path: string | null };

export type HomeInventory = {
  readonly rules: readonly HomeItem[];
  readonly principles: readonly HomeItem[];
  readonly profiles: readonly HomeItem[];
  readonly procedures: readonly HomeItem[];
  readonly templates: readonly HomeItem[];
  readonly roster: readonly { readonly role: string; readonly label: string; readonly provider: string; readonly harness: string; readonly model: string }[];
};

export type MissionDoc = { readonly id: string; readonly title: string; readonly content: string };

export type MissionDetail = {
  readonly status: MissionStatus;
  readonly log: readonly { readonly seq: number; readonly at: string; readonly kind: string; readonly summary: string }[];
  readonly docs: readonly MissionDoc[];
  readonly logProblem?: string;
};

export const MISSION_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function stationCatalog(catalogDir: string): StationEntry[] {
  if (!existsSync(catalogDir)) return [];
  return readdirSync(catalogDir)
    .filter((file) => file.endsWith(".md"))
    .sort()
    .map((file) => {
      const name = file.slice(0, -3);
      const raw = readFileSync(join(catalogDir, file), "utf8");
      const commissionedOn = /\*\*Commissioned:\*\*\s*Yes\b.*?(\d{4}-\d{2}-\d{2})/i.exec(raw)?.[1] ?? null;
      const known = { name, description: firstParagraph(raw), commissioned: /\*\*Commissioned:\*\*\s*Yes/i.test(raw), commissionedOn, ...looks(join(catalogDir, file)) };
      try {
        const station = readStation(catalogDir, name);
        const skillsDir = join(station.path, ".agents", "skills");
        return {
          ...known,
          sim: station.sim,
          checks: station.checks.map((check) => ({ name: check.name, argv: check.argv, cases: check.cases !== undefined })),
          testPaths: station.testPaths,
          env: station.env,
          setup: station.setup.map((step) => step.name),
          skills: existsSync(skillsDir) ? readdirSync(skillsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [],
        };
      } catch (error) {
        return { ...known, sim: false, checks: [], testPaths: [], env: [], setup: [], skills: [], problem: (error as Error).message };
      }
    });
}

function looks(file: string): { system?: string; skyport?: Record<string, unknown> } {
  try {
    const { system, skyport } = jsonBlock(file);
    return {
      ...(typeof system === "string" && system.trim() !== "" ? { system: system.trim() } : {}),
      ...(typeof skyport === "object" && skyport !== null && !Array.isArray(skyport) ? { skyport: skyport as Record<string, unknown> } : {}),
    };
  } catch {
    return {};
  }
}

export function homeInventory(graph: Graph): HomeInventory {
  const items = (kind: string): HomeItem[] =>
    graph.nodes
      .filter((n) => n.kind === kind)
      .map((n) => ({ id: n.id, name: n.name, title: typeof n.meta.title === "string" ? n.meta.title : n.label, path: n.path }))
      .sort((a, b) => a.title.localeCompare(b.title));
  return {
    rules: items("rule"),
    principles: items("principle"),
    profiles: items("profile"),
    procedures: items("procedure"),
    templates: items("template"),
    roster: graph.nodes
      .filter((n) => n.kind === "role" && n.path === ROSTER)
      .sort((a, b) => a.order - b.order)
      .map((n) => ({ role: n.name, label: n.label, provider: String(n.meta.provider ?? ""), harness: String(n.meta.harness ?? ""), model: String(n.meta.model ?? "") })),
  };
}

const MISSION_DOCS: readonly (readonly [string, string, string])[] = [
  ["pre-launch-packet", "Pre-launch packet", "pre-launch-packet.md"],
  ["brief", "Mission Brief", "brief.md"],
  ["mission-report", "Mission Report", "mission-report.md"],
];
const MAX_DOC_CHARS = 64_000;

function readCapped(file: string): string | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const raw = readFileSync(file, "utf8").trim();
    return raw === "" ? undefined : raw.slice(0, MAX_DOC_CHARS);
  } catch {
    return undefined;
  }
}

function missionDocs(context: Context, missionId: string): MissionDoc[] {
  const recordDir = join(context.flightRecordsRoot, missionId);
  const dirs: string[] = [];
  try {
    const state = JSON.parse(readFileSync(join(recordDir, "state.json"), "utf8")) as { dock?: { path?: string } };
    if (typeof state.dock?.path === "string" && state.dock.path !== "") {
      dirs.push(join(state.dock.path, ".mission"));
    }
  } catch {
  }
  dirs.push(join(recordDir, "mission"));
  const docs: MissionDoc[] = [];
  for (const [id, title, file] of MISSION_DOCS) {
    for (const dir of dirs) {
      const content = readCapped(join(dir, file));
      if (content !== undefined) {
        docs.push({ id, title, content });
        break;
      }
    }
  }
  try {
    const verdicts = readdirSync(recordDir).filter((f) => /^review-verdict-\d+\.json$/.test(f)).sort().reverse();
    if (verdicts.length > 0) {
      const content = readCapped(join(recordDir, verdicts[0]!));
      if (content !== undefined) {
        docs.push({ id: "review-verdict", title: "Review verdict", content });
      }
    }
  } catch {
  }
  return docs;
}

export function missionDetail(context: Context, missionId: string): MissionDetail | undefined {
  if (!MISSION_ID.test(missionId) || !existsSync(join(context.flightRecordsRoot, missionId, "state.json"))) return undefined;
  const [status] = collectStatuses(context, missionId);
  if (status === undefined) return undefined;
  const docs = missionDocs(context, missionId);
  try {
    const log = readMissionLog(context, missionId).map((entry) => ({ seq: entry.seq, at: entry.at, kind: entry.kind, summary: summarize(entry.data) }));
    return { status, log, docs };
  } catch (error) {
    return { status, log: [], docs, logProblem: (error as Error).message };
  }
}

function summarize(data: unknown): string {
  const d = (data ?? {}) as Record<string, unknown>;
  const reasons = Array.isArray(d.reasons) ? d.reasons.filter((r): r is string => typeof r === "string") : [];
  const parts = [
    typeof d.verdict === "string" ? d.verdict : undefined,
    typeof d.exit === "string" ? d.exit : undefined,
    typeof d.id === "number" ? `Scope Lock ${d.id}` : undefined,
    Array.isArray(d.allowedFiles) ? `allowed ${d.allowedFiles.join(", ")}` : undefined,
    typeof d.branch === "string" ? `on ${d.branch}` : undefined,
    typeof d.crewHarness === "string" ? `packed for ${d.crewHarness}` : undefined,
    typeof d.pullRequest === "number" ? `PR #${d.pullRequest}` : undefined,
    typeof d.blocking === "number" ? `${d.blocking} blocking` : undefined,
    typeof d.mergedSha === "string" ? `merged as ${d.mergedSha.slice(0, 7)}` : undefined,
    typeof d.reason === "string" ? d.reason : undefined,
    ...reasons,
  ];
  return parts.filter((p) => p !== undefined).join(" · ");
}
