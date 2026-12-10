import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { jsonBlock, readStation } from "../runner/catalog.ts";
import { type Context, collectStatuses, readMissionLog } from "../runner/cli.ts";
import { type GateAttempt, type GateProgress, gateAttempts, readGateProgress } from "../runner/gate.ts";
import { git } from "../runner/git.ts";
import { currentScopeLock } from "../runner/scope-lock.ts";
import type { MissionStatus } from "../runner/status.ts";
import type { CommissionStateRecord } from "../workflows/commission-engine.ts";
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

export type MissionDiffFile = {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
  readonly patch: string;
};

export type MissionDiff = {
  readonly baseSha: string;
  readonly headSha: string;
  readonly repository?: string;
  readonly commits: readonly { readonly sha: string; readonly subject: string }[];
  readonly files: readonly MissionDiffFile[];
  readonly truncated: boolean;
};

export type MissionDetail = {
  readonly status: MissionStatus;
  readonly log: readonly { readonly seq: number; readonly at: string; readonly kind: string; readonly summary: string }[];
  readonly docs: readonly MissionDoc[];
  readonly attempts: readonly Pick<GateAttempt, "gate" | "verdict" | "at" | "head" | "reasons" | "steps" | "charged">[];
  readonly progress?: GateProgress;
  readonly diff?: MissionDiff;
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
    const verdicts = readdirSync(recordDir)
      .filter((f) => /^review-verdict-\d+\.json$/.test(f))
      .sort((a, b) => Number(/\d+/.exec(b)?.[0] ?? 0) - Number(/\d+/.exec(a)?.[0] ?? 0));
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

function missionDiff(recordDir: string, headSha: string | undefined): MissionDiff | undefined {
  if (!headSha) return undefined;
  try {
    const state = JSON.parse(readFileSync(join(recordDir, "state.json"), "utf8")) as {
      dock?: { path?: string; stationPath?: string; baseSha?: string };
      pinnedStation?: { repository?: string };
    };
    const baseSha = currentScopeLock(recordDir)?.baseSha ?? state.dock?.baseSha;
    if (!baseSha || baseSha === headSha) return undefined;
    const cwd = state.dock?.path && existsSync(state.dock.path) ? state.dock.path : state.dock?.stationPath;
    if (!cwd || !existsSync(cwd)) return undefined;
    const logRaw = git(cwd, ["log", "--format=%H%x09%s", `${baseSha}..${headSha}`]);
    const commits = logRaw
      ? logRaw.split(/\r?\n/).filter(Boolean).map((line) => {
          const [sha = "", ...rest] = line.split("\t");
          return { sha, subject: rest.join("\t") };
        })
      : [];
    const statRaw = git(cwd, ["diff", "--numstat", baseSha, headSha]);
    const stats = new Map<string, { additions: number; deletions: number }>();
    for (const line of statRaw.split(/\r?\n/).filter(Boolean)) {
      const [add = "0", del = "0", ...pathParts] = line.split("\t");
      const path = pathParts.join("\t");
      if (path) stats.set(path, { additions: Number(add) || 0, deletions: Number(del) || 0 });
    }
    const rawPatch = git(cwd, ["diff", "--no-color", "--unified=3", baseSha, headSha]);
    const truncated = rawPatch.length > MAX_DOC_CHARS;
    const patchSlice = truncated ? rawPatch.slice(0, MAX_DOC_CHARS) : rawPatch;
    const sections = patchSlice.split(/^diff --git /m).filter(Boolean);
    const patches = new Map<string, string>();
    for (const section of sections) {
      const firstLine = section.split(/\r?\n/, 1)[0] ?? "";
      const match = / b\/(.+)$/.exec(firstLine);
      const path = match?.[1] ?? "";
      const hunkStart = section.indexOf("\n@@");
      if (path) patches.set(path, hunkStart === -1 ? section.trim() : section.slice(hunkStart + 1).trimEnd());
    }
    const paths = [...new Set([...stats.keys(), ...patches.keys()])];
    const files: MissionDiffFile[] = paths.map((path) => ({
      path,
      additions: stats.get(path)?.additions ?? 0,
      deletions: stats.get(path)?.deletions ?? 0,
      patch: patches.get(path) ?? "",
    }));
    if (commits.length === 0 && files.length === 0) return undefined;
    const repository = typeof state.pinnedStation?.repository === "string" ? state.pinnedStation.repository : undefined;
    return { baseSha, headSha, ...(repository ? { repository } : {}), commits, files, truncated };
  } catch {
    return undefined;
  }
}

export function missionDetail(context: Context, missionId: string): MissionDetail | undefined {
  if (!MISSION_ID.test(missionId) || !existsSync(join(context.flightRecordsRoot, missionId, "state.json"))) return undefined;
  const [status] = collectStatuses(context, missionId);
  if (status === undefined) return undefined;
  const recordDir = join(context.flightRecordsRoot, missionId);
  const docs = missionDocs(context, missionId);
  const progress = readGateProgress(recordDir);
  const attempts = gateAttempts(recordDir).map(({ gate, verdict, at, head, reasons, steps, charged }) => ({ gate, verdict, at, head, reasons, steps, charged }));
  const diff = missionDiff(recordDir, status.head);
  try {
    const log = readMissionLog(context, missionId).map((entry) => ({ seq: entry.seq, at: entry.at, kind: entry.kind, summary: summarize(entry.data) }));
    return { status, log, docs, attempts, ...(progress === undefined ? {} : { progress }), ...(diff === undefined ? {} : { diff }) };
  } catch (error) {
    return { status, log: [], docs, attempts, ...(progress === undefined ? {} : { progress }), ...(diff === undefined ? {} : { diff }), logProblem: (error as Error).message };
  }
}

export function commissioningStates(flightRecordsRoot: string): CommissionStateRecord[] {
  const dir = join(flightRecordsRoot, "_commissioning");
  if (!existsSync(dir)) return [];
  const out: CommissionStateRecord[] = [];
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".json")).sort()) {
    try {
      const parsed = JSON.parse(readFileSync(join(dir, file), "utf8")) as CommissionStateRecord;
      if (parsed && typeof parsed.station === "string" && typeof parsed.phase === "string") {
        out.push(parsed);
      }
    } catch {
    }
  }
  return out;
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
