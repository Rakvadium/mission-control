import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readStation } from "../runner/catalog.ts";
import { type Context, collectStatuses, readMissionLog } from "../runner/cli.ts";
import { gateAttempts, type GateAttempt } from "../runner/gate.ts";
import type { LogEntry } from "../runner/mission-log.ts";
import { storedReviews } from "../runner/review.ts";
import type { ScopeLock } from "../runner/scope-lock.ts";
import { CLI, firstParagraph, ROSTER, SUBMIT } from "./graph.ts";
import { ItemError } from "./items.ts";
import { MISSION_ID } from "./skyport.ts";

export type Lane = { readonly id: string; readonly label: string; readonly provider: string; readonly harness: string; readonly model: string };

export type ProfileStage = { readonly number: number; readonly name: string; readonly owner: string; readonly gate: string; readonly onFailure: string };

export type PlanStep = {
  readonly id: string;
  readonly lane: string;
  readonly kind: "step" | "gate" | "hold";
  readonly label: string;
  readonly stage: ProfileStage | null;
  readonly runs: readonly string[];
  readonly enforces: readonly { readonly path: string; readonly title: string; readonly enforcedBy: string }[];
  readonly fills: readonly { readonly path: string; readonly title: string }[];
  readonly writes: readonly string[];
};

export type PlanEdge = { readonly from: string; readonly to: string; readonly kind: "main" | "refuse" | "hold"; readonly label: string };

export type FlightPlan = {
  readonly profile: { readonly name: string; readonly title: string; readonly path: string; readonly description: string };
  readonly lanes: readonly Lane[];
  readonly steps: readonly PlanStep[];
  readonly edges: readonly PlanEdge[];
  readonly budgets: readonly { readonly limit: string; readonly value: string }[];
  readonly retryBudget: number | null;
  readonly problems: readonly string[];
};

type StepSpec = {
  readonly id: string;
  readonly lane: string;
  readonly kind: PlanStep["kind"];
  readonly label?: string;
  readonly stage?: string;
  readonly runs?: readonly string[];
  readonly rules?: readonly string[];
  readonly template?: string;
  readonly records?: readonly string[];
  readonly logs?: readonly string[];
};

const PROFILE = "bug-fix";
const FLIGHT_DIRECTOR: Lane = { id: "flight-director", label: "Flight Director", provider: "human", harness: "", model: "" };
const RUNNER: Lane = { id: "runner", label: "Runner", provider: "deterministic", harness: "node", model: "mc.ts" };

const STEPS: readonly StepSpec[] = [
  { id: "brief", lane: "capcom", kind: "step", label: "Brief", template: "mission-brief" },
  { id: "dock", lane: "capcom", kind: "step", label: "Dock", runs: ["mc dock"], rules: ["crew-writes-dock-only"], records: ["state.json", "kit.json"], logs: ["docked"] },
  { id: "explore", lane: "crew", kind: "step", stage: "Explore + plan", rules: ["crew-writes-dock-only"], template: "pre-launch-packet" },
  { id: "approve", lane: "flight-director", kind: "hold", stage: "Pre-launch approval", runs: ["mc approve"], records: ["scope-locks"], logs: ["approved"] },
  { id: "test", lane: "crew", kind: "step", label: "Failing test", stage: "Reproduce", runs: ["submit.ts"], rules: ["crew-writes-dock-only", "no-secrets"] },
  { id: "reproduce", lane: "runner", kind: "gate", stage: "Reproduce", runs: ["mc reproduce"], records: ["gates"], logs: ["reproduce"] },
  { id: "fix", lane: "crew", kind: "step", stage: "Fix", runs: ["submit.ts"], rules: ["crew-writes-dock-only", "no-secrets"] },
  { id: "verify", lane: "runner", kind: "gate", stage: "Verify", runs: ["mc fix"], rules: ["no-secrets"], records: ["gates", "evidence"], logs: ["fix"] },
  { id: "push", lane: "capcom", kind: "step", label: "Push + PR", runs: ["mc push"], rules: ["no-push-to-main"], records: ["state.json"], logs: ["pushed"] },
  { id: "read", lane: "reviewer", kind: "step", stage: "Independent Review" },
  { id: "review", lane: "runner", kind: "gate", stage: "Independent Review", runs: ["mc review"], rules: ["verified-before-land"], records: ["reviews"], logs: ["reviewed"] },
  { id: "land", lane: "flight-director", kind: "hold", label: "Go to land", stage: "Validate + Land", runs: ["mc land"], rules: ["land-on-go", "verified-before-land"], records: ["land.json"], logs: ["landed", "land-refused", "land-hold"] },
  { id: "recover", lane: "capcom", kind: "step", label: "Recovery", runs: ["mc recover"], template: "mission-report", records: ["mission"], logs: ["recovery"] },
];

const MAIN = ["brief", "dock", "explore", "approve", "test", "reproduce", "fix", "verify", "push", "read", "review", "land", "recover"];

const LOOPS: readonly (Omit<PlanEdge, "label"> & { readonly label: string | ((stage: ProfileStage) => string) })[] = [
  { from: "reproduce", to: "test", kind: "refuse", label: (s) => s.onFailure },
  { from: "verify", to: "fix", kind: "refuse", label: (s) => s.onFailure.split(/, or /)[0] ?? s.onFailure },
  { from: "review", to: "fix", kind: "refuse", label: (s) => s.onFailure.split(";")[0] ?? s.onFailure },
  { from: "land", to: "fix", kind: "refuse", label: (s) => s.onFailure },
  { from: "approve", to: "recover", kind: "refuse", label: (s) => s.onFailure },
  { from: "reproduce", to: "flight-director", kind: "hold", label: "base failure or Safe Mode" },
  { from: "verify", to: "flight-director", kind: "hold", label: "Hold, base failure or Safe Mode" },
  { from: "review", to: "flight-director", kind: "hold", label: "second round requests changes" },
];

const plain = (cell: string): string => cell.replace(/\*\*/g, "").trim();

function tableUnder(raw: string, heading: string): string[][] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => l.trim() === heading);
  if (start === -1) return [];
  const rows: string[][] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    if (!line.startsWith("|")) {
      if (rows.length > 0) break;
      continue;
    }
    rows.push(line.split("|").slice(1, -1).map(plain));
  }
  return rows.slice(2);
}

export function flightPlan(root: string): FlightPlan {
  const problems: string[] = [];
  const profilePath = `profiles/${PROFILE}.md`;
  const profileRaw = existsSync(join(root, profilePath)) ? readFileSync(join(root, profilePath), "utf8") : "";
  if (profileRaw === "") problems.push(`${profilePath} is missing`);
  const stages: ProfileStage[] = tableUnder(profileRaw, "## Stages").map(([number = "", name = "", owner = "", gate = "", onFailure = ""]) => ({ number: Number(number), name, owner, gate, onFailure }));
  const budgets = tableUnder(profileRaw, "## Budgets").map(([limit = "", value = ""]) => ({ limit, value }));
  let retryBudget: number | null = null;
  try {
    const block = /```json\r?\n([\s\S]*?)\r?\n```/.exec(profileRaw)?.[1];
    const value = block === undefined ? undefined : (JSON.parse(block) as { retryBudget?: unknown }).retryBudget;
    retryBudget = typeof value === "number" ? value : null;
  } catch {
    retryBudget = null;
  }
  if (retryBudget === null) problems.push(`${profilePath} has no retryBudget for the runner`);

  const roster = existsSync(join(root, ROSTER)) ? (JSON.parse(readFileSync(join(root, ROSTER), "utf8")) as Record<string, Record<string, string>>) : {};
  const lanes: Lane[] = [
    FLIGHT_DIRECTOR,
    ...Object.entries(roster).map(([id, a]) => ({ id, label: id === "capcom" ? "CAPCOM" : `${id[0]?.toUpperCase()}${id.slice(1)}`, provider: a.provider ?? "", harness: a.harness ?? "", model: a.model ?? "" })),
    RUNNER,
  ];

  const usage = existsSync(join(root, CLI)) ? (/const USAGE = `([\s\S]*?)`/.exec(readFileSync(join(root, CLI), "utf8"))?.[1] ?? "") : "";
  const runnerDir = join(root, "ground-support", "runner");
  const runnerSource = existsSync(runnerDir)
    ? readdirSync(runnerDir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).map((f) => readFileSync(join(runnerDir, f), "utf8")).join("\n")
    : "";
  const logKinds = new Set([...runnerSource.matchAll(/appendEntry\([^"]*"([a-z-]+)"/g)].map((m) => m[1]));

  const steps: PlanStep[] = STEPS.map((spec) => {
    const stage = spec.stage === undefined ? null : stages.find((s) => s.name === spec.stage) ?? null;
    const lane = lanes.find((l) => l.id === spec.lane);
    if (lane === undefined) problems.push(`${spec.id} sits on a lane the Crew Roster doesn't list: ${spec.lane}`);
    if (spec.stage !== undefined && stage === null) problems.push(`${profilePath} has no Stage named ${spec.stage}`);
    if (stage !== null && lane !== undefined && !stage.owner.toLowerCase().includes(lane.label.toLowerCase())) {
      problems.push(`${profilePath} gives ${stage.name} to ${stage.owner}, not ${lane.label}`);
    }
    if (stage !== null && spec.kind === "gate" && !stage.gate.startsWith("Automatic")) problems.push(`${profilePath} doesn't make ${stage.name} an automatic gate`);
    if (stage !== null && spec.kind === "hold" && !stage.gate.startsWith("Built-in Hold")) problems.push(`${profilePath} doesn't make ${stage.name} a Built-in Hold`);
    const gateCommand = stage === null ? undefined : /`(mc [a-z-]+)`/.exec(stage.gate)?.[1];
    if (spec.kind === "gate" && gateCommand !== undefined && !(spec.runs ?? []).includes(gateCommand)) {
      problems.push(`${profilePath} gates ${stage?.name} with ${gateCommand}, which the Flight Plan doesn't run`);
    }
    for (const command of spec.runs ?? []) {
      const known = command === "submit.ts" ? existsSync(join(root, SUBMIT)) : new RegExp(`^\\s*${command}\\b`, "m").test(usage);
      if (!known) problems.push(`the runner has no ${command}`);
    }
    for (const record of spec.records ?? []) {
      if (!runnerSource.includes(`"${record}"`)) problems.push(`the runner never writes ${record}`);
    }
    for (const kind of spec.logs ?? []) {
      if (!logKinds.has(kind)) problems.push(`the runner never logs ${kind}`);
    }
    const enforces = (spec.rules ?? []).flatMap((name) => {
      const path = `flight-rules/${name}.md`;
      if (!existsSync(join(root, path))) {
        problems.push(`${path} is missing`);
        return [];
      }
      const raw = readFileSync(join(root, path), "utf8");
      return [{ path, title: /^#\s+(.+)$/m.exec(raw)?.[1]?.trim() ?? name, enforcedBy: /\*\*Enforced by:\*\*\s*(.*)/.exec(raw)?.[1]?.trim() ?? "" }];
    });
    const fills = spec.template === undefined ? [] : [`templates/${spec.template}.md`].flatMap((path) => {
      if (!existsSync(join(root, path))) {
        problems.push(`${path} is missing`);
        return [];
      }
      return [{ path, title: /^#\s+(.+)$/m.exec(readFileSync(join(root, path), "utf8"))?.[1]?.trim() ?? path }];
    });
    const label = spec.label ?? (spec.kind === "gate" && gateCommand !== undefined ? `${gateCommand[3]?.toUpperCase()}${gateCommand.slice(4)}` : spec.stage ?? spec.id);
    return {
      id: spec.id,
      lane: spec.lane,
      kind: spec.kind,
      label,
      stage,
      runs: spec.runs ?? [],
      enforces,
      fills,
      writes: [...(spec.records ?? []).map((r) => (r.includes(".") ? r : `${r}/`)), ...(spec.logs ?? []).map((k) => `mission.log: ${k}`)],
    };
  });
  for (const stage of stages) {
    if (!STEPS.some((s) => s.stage === stage.name)) problems.push(`${profilePath} Stage ${stage.number}, ${stage.name}, has no place on the Flight Plan`);
  }

  const edges: PlanEdge[] = [
    ...MAIN.slice(1).map((to, i) => ({ from: MAIN[i] ?? "", to, kind: "main" as const, label: "" })),
    ...LOOPS.map((loop) => {
      const stage = steps.find((s) => s.id === loop.from)?.stage;
      const label = typeof loop.label === "string" ? loop.label : stage ? loop.label(stage) : "";
      return { from: loop.from, to: loop.to, kind: loop.kind, label };
    }),
  ];

  return {
    profile: { name: PROFILE, title: /^#\s+(.+)$/m.exec(profileRaw)?.[1]?.trim() ?? PROFILE, path: profilePath, description: firstParagraph(profileRaw) },
    lanes,
    steps,
    edges,
    budgets,
    retryBudget,
    problems,
  };
}

export type Tone = "done" | "refused" | "hold";

export type FlightEvent = { readonly at: string; readonly minutes: number; readonly lane: string; readonly tone: Tone; readonly title: string; readonly detail: readonly string[]; readonly source: string };

export type FlightLog = {
  readonly missionId: string;
  readonly station: string;
  readonly sim: boolean;
  readonly stage: string;
  readonly outcome: string;
  readonly pullRequest: number | null;
  readonly fixRuns: number;
  readonly reviewRounds: number;
  readonly events: readonly FlightEvent[];
  readonly problems: readonly string[];
};

const short = (sha: unknown): string => (typeof sha === "string" ? sha.slice(0, 7) : "");
const VERDICT_TONE: Record<GateAttempt["verdict"], Tone> = { accepted: "done", refused: "refused", infrastructure: "refused", hold: "hold", "safe-mode": "hold" };

function scopeLocks(recordsDir: string): ScopeLock[] {
  const directory = join(recordsDir, "scope-locks");
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => /^\d{4}\.json$/.test(name))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(directory, name), "utf8")) as ScopeLock);
}

export function flightLog(context: Context, missionId: string): FlightLog | undefined {
  if (!MISSION_ID.test(missionId)) throw new ItemError("a mission id is lowercase letters, digits and hyphens, at most 40");
  const recordsDir = join(context.flightRecordsRoot, missionId);
  if (!existsSync(join(recordsDir, "state.json"))) return undefined;
  const problems: string[] = [];
  const [status] = collectStatuses(context, missionId);
  if (status === undefined) return undefined;
  let sim = false;
  try {
    sim = readStation(context.catalogDir, status.station).sim;
  } catch (error) {
    problems.push((error as Error).message);
  }
  let entries: LogEntry[] = [];
  try {
    entries = readMissionLog(context, missionId);
  } catch (error) {
    problems.push(`the Mission Log can't be read: ${(error as Error).message}`);
  }

  const raw: Omit<FlightEvent, "minutes">[] = [];
  const locks = scopeLocks(recordsDir);
  for (const lock of locks) {
    raw.push({ at: lock.approvedAt, lane: "flight-director", tone: "done", title: `Pre-launch approved · Scope Lock ${lock.id}`, detail: [`allowed ${lock.allowedFiles.join(", ")}`, `base ${short(lock.baseSha)}`], source: `scope-locks/${String(lock.id).padStart(4, "0")}.json` });
  }
  const attempts = gateAttempts(recordsDir);
  for (const a of attempts) {
    const gate = a.gate === "fix" ? "Fix" : "Reproduce";
    const expected = a.steps.filter((s) => s.outcome === s.expected).length;
    raw.push({
      at: a.at,
      lane: "runner",
      tone: VERDICT_TONE[a.verdict] ?? "refused",
      title: `${gate} ${a.verdict}`,
      detail: [
        ...a.reasons,
        ...(a.steps.length > 0 ? [`${expected} of ${a.steps.length} steps as expected`] : []),
        `head ${short(a.head)} · Scope Lock ${a.scopeLockId}`,
        a.charged ? "charged against the retry budget" : "not charged",
        ...(a.flakes.length > 0 ? [`flakes: ${a.flakes.join(", ")}`] : []),
      ],
      source: "gates/",
    });
  }
  const reviews = storedReviews(recordsDir);
  let rounds = 0;
  for (const r of reviews) {
    if (r.verdict === "request-changes") rounds += 1;
    const tone: Tone = r.verdict === "approve" ? "done" : rounds >= status.budget.reviewLimit ? "hold" : "refused";
    raw.push({
      at: r.at,
      lane: "reviewer",
      tone,
      title: `Review ${r.verdict}`,
      detail: [...r.blocking.map((f) => `blocking: ${f.summary}${f.file === undefined ? "" : ` (${f.file})`}`), `${r.nonBlocking.length} non-blocking`, `sha ${short(r.sha)} · ${r.reviewerProvider} thread ${r.threadId}`],
      source: "reviews/",
    });
  }
  const covered = new Set([...(locks.length > 0 ? ["approved"] : []), ...(attempts.length > 0 ? ["reproduce", "fix"] : []), ...(reviews.length > 0 ? ["reviewed"] : [])]);
  for (const entry of entries) {
    if (covered.has(entry.kind)) continue;
    raw.push({ ...logEvent(entry, status.kit), source: `mission.log #${entry.seq}` });
  }

  raw.sort((a, b) => a.at.localeCompare(b.at));
  const start = raw[0] === undefined ? 0 : Date.parse(raw[0].at);
  return {
    missionId,
    station: status.station,
    sim,
    stage: status.stage,
    outcome: status.detail,
    pullRequest: status.pullRequest ?? null,
    fixRuns: attempts.filter((a) => a.gate === "fix").length,
    reviewRounds: reviews.length,
    events: raw.map((e) => ({ ...e, minutes: (Date.parse(e.at) - start) / 60000 })),
    problems,
  };
}

function logEvent(entry: LogEntry, kit: { readonly harness: string; readonly flightRules: readonly string[]; readonly principles: readonly string[]; readonly profile: string } | undefined): Omit<FlightEvent, "minutes" | "source"> {
  const d = (entry.data ?? {}) as Record<string, unknown>;
  const reasons = Array.isArray(d.reasons) ? d.reasons.map(String) : typeof d.reason === "string" ? [d.reason] : [];
  const base = { at: entry.at };
  switch (entry.kind) {
    case "docked":
      return { ...base, lane: "capcom", tone: "done", title: "Docked", detail: [`on ${String(d.branch ?? "")} from ${short(d.baseSha)}`, `packed for ${String(d.crewHarness ?? "")}`, ...(kit ? [`Kit: ${kit.flightRules.length} Flight Rules, ${kit.principles.length} Principles, ${kit.profile}`] : [])] };
    case "approved":
      return { ...base, lane: "flight-director", tone: "done", title: `Pre-launch approved · Scope Lock ${String(d.id ?? "")}`, detail: Array.isArray(d.allowedFiles) ? [`allowed ${d.allowedFiles.join(", ")}`] : [] };
    case "reproduce":
    case "fix":
      return { ...base, lane: "runner", tone: VERDICT_TONE[d.verdict as GateAttempt["verdict"]] ?? "refused", title: `${entry.kind === "fix" ? "Fix" : "Reproduce"} ${String(d.verdict ?? "")}`, detail: [...reasons, `head ${short(d.head)}`] };
    case "reviewed":
      return { ...base, lane: "reviewer", tone: d.verdict === "approve" ? "done" : "refused", title: `Review ${String(d.verdict ?? "")}`, detail: [`${String(d.blocking ?? 0)} blocking`, `sha ${short(d.sha)}`] };
    case "pushed":
      return { ...base, lane: "capcom", tone: "done", title: `Pushed · PR #${String(d.pullRequest ?? "")}`, detail: [] };
    case "landed":
      return { ...base, lane: "flight-director", tone: "done", title: `Landed as ${short(d.mergedSha)}`, detail: [`PR #${String(d.pullRequest ?? "")}`, d.mergedBy === "outside" ? "merged by hand outside the runner" : "merged by the runner on the Go", `head ${short(d.headSha)}`] };
    case "land-refused":
      return { ...base, lane: "runner", tone: "refused", title: "Land refused", detail: reasons };
    case "land-hold":
      return { ...base, lane: "runner", tone: "hold", title: "Land on hold", detail: reasons };
    case "recovery":
      return { ...base, lane: "capcom", tone: "done", title: `Recovered · ${String(d.exit ?? "")}`, detail: [] };
    default:
      return { ...base, lane: "runner", tone: "done", title: entry.kind, detail: [] };
  }
}
