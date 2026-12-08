import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readStation } from "../runner/catalog.ts";
import { type Context, collectStatuses, readMissionLog } from "../runner/cli.ts";
import { GATE_KINDS, type GateKind, isGateKind } from "../runner/gate.ts";
import type { LogEntry } from "../runner/mission-log.ts";
import { CLI, firstParagraph, ROSTER } from "./graph.ts";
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
  readonly profiles: readonly string[];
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
  readonly gate?: GateKind;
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
  { id: "test", lane: "crew", kind: "step", label: "Failing test", stage: "Reproduce", rules: ["crew-writes-dock-only", "no-secrets"] },
  { id: "reproduce", lane: "runner", kind: "gate", stage: "Reproduce", gate: "reproduce", runs: ["mc reproduce"], records: ["gates"], logs: ["reproduce"] },
  { id: "fix", lane: "crew", kind: "step", stage: "Fix", rules: ["crew-writes-dock-only", "no-secrets"] },
  { id: "verify", lane: "runner", kind: "gate", stage: "Verify", gate: "fix", runs: ["mc fix"], rules: ["no-secrets"], records: ["gates", "evidence"], logs: ["fix"] },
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

function dynamicSpecs(
  settings: { readonly gates: readonly GateKind[]; readonly plan: boolean; readonly review: string; readonly holds: { readonly preLaunch: string; readonly land: string } },
): { readonly steps: readonly StepSpec[]; readonly loops: readonly (Omit<PlanEdge, "label"> & { readonly label: string })[] } {
  const steps: StepSpec[] = [
    { id: "brief", lane: "capcom", kind: "step", label: "Brief", template: "mission-brief" },
    { id: "dock", lane: "capcom", kind: "step", label: "Dock", runs: ["mc dock"], rules: ["crew-writes-dock-only"], records: ["state.json", "kit.json"], logs: ["docked"] },
  ];
  const loops: (Omit<PlanEdge, "label"> & { readonly label: string })[] = [];
  if (settings.plan) {
    steps.push({ id: "explore", lane: "crew", kind: "step", label: "Explore + plan", rules: ["crew-writes-dock-only"], template: "pre-launch-packet" });
  }
  steps.push({
    id: "approve",
    lane: "flight-director",
    kind: "hold",
    label: settings.holds.preLaunch === "always" ? "Pre-launch approval" : `Scope (${settings.holds.preLaunch})`,
    runs: ["mc approve"],
    records: ["scope-locks"],
    logs: ["approved"],
  });
  loops.push({ from: "approve", to: "recover", kind: "refuse", label: "Rejection → Recovery" });
  let lastCrewStep = "approve";
  for (const gate of settings.gates) {
    const crewId = `crew-${gate}`;
    const gateId = `gate-${gate}`;
    const crewLabel = gate === "reproduce" ? "Failing test" : gate === "stage" ? "Flight Stages" : gate === "verify" ? "Change" : "Fix";
    steps.push({ id: crewId, lane: "crew", kind: "step", label: crewLabel, rules: ["crew-writes-dock-only", "no-secrets"] });
    steps.push({
      id: gateId,
      lane: "runner",
      kind: "gate",
      label: GATE_KINDS[gate].title,
      gate,
      runs: [gate === "stage" ? "mc submit" : `mc ${gate}`],
      rules: ["no-secrets"],
      records: gate === "fix" || gate === "verify" ? ["gates", "evidence"] : ["gates"],
      logs: [gate],
    });
    loops.push({ from: gateId, to: crewId, kind: "refuse", label: `Recycle to ${crewLabel}` });
    loops.push({ from: gateId, to: "flight-director", kind: "hold", label: "Hold, base failure or Safe Mode" });
    lastCrewStep = crewId;
  }
  steps.push({ id: "push", lane: "capcom", kind: "step", label: "Push + PR", runs: ["mc push"], rules: ["no-push-to-main"], records: ["state.json"], logs: ["pushed"] });
  if (settings.review !== "none") {
    steps.push({ id: "read", lane: "reviewer", kind: "step", label: "Independent Review" });
    steps.push({ id: "review", lane: "runner", kind: "gate", label: "Review", runs: ["mc review"], rules: ["verified-before-land"], records: ["reviews"], logs: ["reviewed"] });
    loops.push({ from: "review", to: lastCrewStep, kind: "refuse", label: "Recycle on blocking findings" });
    loops.push({ from: "review", to: "flight-director", kind: "hold", label: "second round requests changes" });
  }
  steps.push({
    id: "land",
    lane: "flight-director",
    kind: "hold",
    label: settings.holds.land === "always" ? "Go to land" : `Land (${settings.holds.land})`,
    runs: ["mc land"],
    rules: ["land-on-go", "verified-before-land"],
    records: ["land.json"],
    logs: ["landed", "land-refused", "land-hold"],
  });
  loops.push({ from: "land", to: lastCrewStep, kind: "refuse", label: "Request changes" });
  steps.push({ id: "recover", lane: "capcom", kind: "step", label: "Recovery", runs: ["mc recover"], template: "mission-report", records: ["mission"], logs: ["recovery"] });
  return { steps, loops };
}

export function flightPlan(root: string, requestedProfile?: string): FlightPlan {
  const problems: string[] = [];
  const profilesDir = join(root, "profiles");
  const profiles = existsSync(profilesDir)
    ? readdirSync(profilesDir).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3)).sort()
    : [];
  const selected = requestedProfile && /^[a-z0-9][a-z0-9-]*$/.test(requestedProfile) ? requestedProfile : PROFILE;
  const profilePath = `profiles/${selected}.md`;
  const profileRaw = existsSync(join(root, profilePath)) ? readFileSync(join(root, profilePath), "utf8") : "";
  if (profileRaw === "") problems.push(`${profilePath} is missing`);
  const stages: ProfileStage[] = tableUnder(profileRaw, "## Stages").map(([number = "", name = "", owner = "", gate = "", onFailure = ""]) => ({ number: Number(number), name, owner, gate, onFailure }));
  const budgets = tableUnder(profileRaw, "## Budgets").map(([limit = "", value = ""]) => ({ limit, value }));
  let retryBudget: number | null = null;
  let gates: unknown = null;
  let planFlag = true;
  let reviewPolicy = "single";
  let holds = { preLaunch: "always", land: "always" };
  try {
    const block = /```json\r?\n([\s\S]*?)\r?\n```/.exec(profileRaw)?.[1];
    const settings = block === undefined ? {} : (JSON.parse(block) as { retryBudget?: unknown; gates?: unknown; plan?: unknown; review?: unknown; holds?: { preLaunch?: unknown; land?: unknown } });
    retryBudget = typeof settings.retryBudget === "number" && Number.isInteger(settings.retryBudget) && settings.retryBudget > 0 ? settings.retryBudget : null;
    gates = settings.gates ?? null;
    if (typeof settings.plan === "boolean") planFlag = settings.plan;
    if (typeof settings.review === "string") reviewPolicy = settings.review;
    if (typeof settings.holds?.preLaunch === "string") holds = { ...holds, preLaunch: settings.holds.preLaunch };
    if (typeof settings.holds?.land === "string") holds = { ...holds, land: settings.holds.land };
  } catch {
    retryBudget = null;
  }
  if (retryBudget === null) problems.push(`${profilePath} has no retryBudget for the runner`);
  const isBugFix = selected === PROFILE;
  const knownGates = Array.isArray(gates) ? gates.filter(isGateKind) : [];
  const dynamic = isBugFix ? null : dynamicSpecs({ gates: knownGates, plan: planFlag, review: reviewPolicy, holds });
  const specs = dynamic ? dynamic.steps : STEPS;
  const drawn = specs.flatMap((spec) => (spec.gate === undefined ? [] : [spec.gate]));
  if (JSON.stringify(gates) !== JSON.stringify(drawn)) problems.push(`${profilePath} selects the gates ${JSON.stringify(gates)}, but the Flight Plan draws ${drawn.join(", ")}`);

  let roster: Record<string, Record<string, string>> = {};
  try {
    const parsed: unknown = existsSync(join(root, ROSTER)) ? JSON.parse(readFileSync(join(root, ROSTER), "utf8")) : {};
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("expected an object of roles");
    roster = Object.fromEntries(Object.entries(parsed).filter(([, role]) => typeof role === "object" && role !== null)) as Record<string, Record<string, string>>;
  } catch (error) {
    problems.push(`${ROSTER} can't be read: ${(error as Error).message}`);
  }
  const usedLanes = new Set(specs.map((s) => s.lane));
  const lanes: Lane[] = [
    FLIGHT_DIRECTOR,
    ...Object.entries(roster)
      .filter(([id]) => usedLanes.has(id))
      .map(([id, a]) => ({ id, label: id === "capcom" ? "CAPCOM" : `${id[0]?.toUpperCase()}${id.slice(1)}`, provider: a.provider ?? "", harness: a.harness ?? "", model: a.model ?? "" })),
    RUNNER,
  ];

  const usage = existsSync(join(root, CLI)) ? (/const USAGE = `([\s\S]*?)`/.exec(readFileSync(join(root, CLI), "utf8"))?.[1] ?? "") : "";
  const runnerDir = join(root, "ground-support", "runner");
  const runnerFiles = existsSync(runnerDir) ? readdirSync(runnerDir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).map((f) => readFileSync(join(runnerDir, f), "utf8")) : [];
  const runnerSource = runnerFiles.join("\n");
  const writers = runnerFiles.flatMap((file) => file.split(/\n(?=(?:export )?(?:async )?function )/)).filter((chunk) => /\b(?:writeFileSync|mkdirSync|cpSync|renameSync)\(/.test(chunk));
  const writes = (record: string): boolean => {
    const literal = `"${record.replace(/\./g, "\\.")}"`;
    const names = [literal, ...[...runnerSource.matchAll(new RegExp(`const (\\w+) = ${literal};`, "g"))].map((m) => m[1] ?? "")];
    return writers.some((chunk) => names.some((name) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(chunk)));
  };
  const logKinds = new Set([...runnerSource.matchAll(/appendEntry\([^"]*"([a-z-]+)"/g)].map((m) => m[1]));

  const steps: PlanStep[] = specs.map((spec) => {
    const stage = spec.stage === undefined ? null : stages.find((s) => s.name === spec.stage) ?? null;
    const lane = lanes.find((l) => l.id === spec.lane);
    if (lane === undefined) problems.push(`${spec.id} sits on a lane the Crew Roster doesn't list: ${spec.lane}`);
    if (spec.stage !== undefined && stage === null) problems.push(`${profilePath} has no Stage named ${spec.stage}`);
    if (stage !== null && lane !== undefined && !stage.owner.toLowerCase().includes(lane.label.toLowerCase())) {
      problems.push(`${profilePath} gives ${stage.name} to ${stage.owner}, not ${lane.label}`);
    }
    const gateCommand = stage === null ? undefined : /`(mc [a-z-]+)`/.exec(stage.gate)?.[1];
    if (spec.kind === "gate" && gateCommand !== undefined && !(spec.runs ?? []).includes(gateCommand)) {
      problems.push(`${profilePath} gates ${stage?.name} with ${gateCommand}, which the Flight Plan doesn't run`);
    }
    for (const command of spec.runs ?? []) {
      const known = new RegExp(`^\\s*${command}(?![\\w-])`, "m").test(usage);
      if (!known) problems.push(`the runner has no ${command}`);
    }
    for (const record of spec.records ?? []) {
      if (!writes(record)) problems.push(`the runner never writes ${record}`);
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
  if (isBugFix) {
    for (const stage of stages) {
      const kinds = STEPS.filter((s) => s.stage === stage.name).map((s) => s.kind);
      if (kinds.length === 0) {
        problems.push(`${profilePath} Stage ${stage.number}, ${stage.name}, has no place on the Flight Plan`);
        continue;
      }
      const automatic = stage.gate.startsWith("Automatic");
      const hold = stage.gate.startsWith("Built-in Hold");
      if (kinds.includes("gate") !== automatic) problems.push(automatic ? `${profilePath} makes ${stage.name} an automatic gate, which the Flight Plan doesn't draw` : `${profilePath} doesn't make ${stage.name} an automatic gate`);
      if (kinds.includes("hold") !== hold) problems.push(hold ? `${profilePath} makes ${stage.name} a Built-in Hold, which the Flight Plan doesn't draw` : `${profilePath} doesn't make ${stage.name} a Built-in Hold`);
      if (automatic && !/`mc [a-z-]+`/.test(stage.gate)) problems.push(`${profilePath} names no mc command for the ${stage.name} gate`);
    }
  }

  const mainIds = dynamic ? specs.map((s) => s.id) : MAIN;
  const activeLoops = dynamic ? dynamic.loops : LOOPS;
  const edges: PlanEdge[] = [
    ...mainIds.slice(1).map((to, i) => ({ from: mainIds[i] ?? "", to, kind: "main" as const, label: "" })),
    ...activeLoops.map((loop) => {
      const stage = steps.find((s) => s.id === loop.from)?.stage;
      const label = typeof loop.label === "string" ? loop.label : stage ? loop.label(stage) : "";
      return { from: loop.from, to: loop.to, kind: loop.kind, label };
    }),
  ];

  return {
    profile: { name: selected, title: /^#\s+(.+)$/m.exec(profileRaw)?.[1]?.trim() ?? selected, path: profilePath, description: firstParagraph(profileRaw) },
    profiles,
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
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);
const objects = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null) : []);
const VERDICT_TONE: Record<string, Tone> = { accepted: "done", refused: "refused", infrastructure: "refused", hold: "hold", "safe-mode": "hold" };

function records(recordsDir: string, folder: string, keep: RegExp, problems: string[]): { source: string; value: Record<string, unknown> }[] {
  const directory = join(recordsDir, folder);
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => keep.test(name))
    .sort()
    .flatMap((name) => {
      const source = `${folder}/${name}`;
      try {
        const value = JSON.parse(readFileSync(join(directory, name), "utf8")) as unknown;
        if (typeof value === "object" && value !== null && !Array.isArray(value)) return [{ source, value: value as Record<string, unknown> }];
        problems.push(`${source} isn't a record`);
      } catch (error) {
        problems.push(`${source} can't be read: ${(error as Error).message}`);
      }
      return [];
    });
}

export function flightLog(context: Context, missionId: string): FlightLog | undefined {
  if (!MISSION_ID.test(missionId)) throw new ItemError("a mission id is lowercase letters, digits and hyphens, at most 40");
  const recordsDir = join(context.flightRecordsRoot, missionId);
  if (!existsSync(join(recordsDir, "state.json"))) return undefined;
  const problems: string[] = [];
  const status = collectStatuses(context).find((s) => s.missionId === missionId);
  if (status === undefined) return undefined;
  if (status.stage === "unreadable") problems.push(status.detail);
  let sim = false;
  try {
    sim = status.station !== "" && readStation(context.catalogDir, status.station).sim;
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
  const add = (source: string, build: () => Omit<FlightEvent, "minutes" | "source">): void => {
    try {
      const event = build();
      if (typeof event.at !== "string" || Number.isNaN(Date.parse(event.at))) problems.push(`${source} has no timestamp`);
      else raw.push({ ...event, source });
    } catch (error) {
      problems.push(`${source} can't be read: ${(error as Error).message}`);
    }
  };
  const locks = records(recordsDir, "scope-locks", /^\d{4}\.json$/, problems);
  for (const { source, value: l } of locks) {
    const stages = (l.flightPlan as { stages?: unknown } | undefined)?.stages;
    add(source, () => ({ at: l.approvedAt as string, lane: "flight-director", tone: "done", title: `Pre-launch approved · Scope Lock ${String(l.id)}`, detail: [`allowed ${texts(l.allowedFiles).join(", ")}`, `base ${short(l.baseSha)}`, ...(typeof stages === "number" ? [`Flight Plan of ${stages} Stages`] : [])] }));
  }
  const attempts = records(recordsDir, "gates", /\.json$/, problems);
  for (const { source, value: a } of attempts) {
    const steps = objects(a.steps);
    const expected = steps.filter((s) => s.outcome === s.expected).length;
    const flakes = texts(a.flakes);
    add(source, () => ({
      at: a.at as string,
      lane: "runner",
      tone: VERDICT_TONE[String(a.verdict)] ?? "refused",
      title: `${gateTitle(a.gate, a.record)} ${String(a.verdict)}`,
      detail: [
        ...texts(a.reasons),
        ...(steps.length > 0 ? [`${expected} of ${steps.length} steps as expected`] : []),
        `head ${short(a.head)} · Scope Lock ${String(a.scopeLockId)}`,
        a.charged === true ? "charged against the retry budget" : "not charged",
        ...(flakes.length > 0 ? [`flakes: ${flakes.join(", ")}`] : []),
      ],
    }));
  }
  const reviews = records(recordsDir, "reviews", /\.json$/, problems);
  let rounds = 0;
  for (const { source, value: r } of reviews) {
    if (r.verdict === "request-changes") rounds += 1;
    const tone: Tone = r.verdict === "approve" ? "done" : rounds >= status.budget.reviewLimit ? "hold" : "refused";
    add(source, () => ({
      at: r.at as string,
      lane: "reviewer",
      tone,
      title: `Review ${String(r.verdict)}`,
      detail: [
        ...objects(r.blocking).map((f) => `blocking: ${String(f.summary)}${typeof f.file === "string" ? ` (${f.file})` : ""}`),
        `${objects(r.nonBlocking).length} non-blocking`,
        `sha ${short(r.sha)} · ${String(r.reviewerProvider)} thread ${String(r.threadId)}`,
      ],
    }));
  }
  const covered = new Set<string>([
    ...(locks.length > 0 ? ["approved"] : []),
    ...Object.keys(GATE_KINDS).filter((gate) => attempts.some((a) => a.value.gate === gate)),
    ...(reviews.length > 0 ? ["reviewed"] : []),
  ]);
  for (const entry of entries) {
    if (covered.has(entry.kind)) continue;
    add(`mission.log #${entry.seq}`, () => logEvent(entry, status.kit));
  }

  raw.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const start = raw[0] === undefined ? 0 : Date.parse(raw[0].at);
  return {
    missionId,
    station: status.station,
    sim,
    stage: status.stage,
    outcome: status.detail,
    pullRequest: status.pullRequest ?? null,
    fixRuns: attempts.filter((a) => a.value.gate === status.gates.at(-1)?.kind).length,
    reviewRounds: reviews.length,
    events: raw.map((e) => ({ ...e, minutes: (Date.parse(e.at) - start) / 60000 })),
    problems,
  };
}

function gateTitle(gate: unknown, record: unknown): string {
  const { stage, stages } = (record ?? {}) as { stage?: unknown; stages?: unknown };
  if (gate === "stage" && typeof stage === "number" && typeof stages === "number") return `Stage ${stage} of ${stages}`;
  return isGateKind(gate) ? GATE_KINDS[gate].title : String(gate);
}

function logEvent(entry: LogEntry, kit: { readonly harness: string; readonly flightRules: readonly string[]; readonly principles: readonly string[]; readonly profile: string } | undefined): Omit<FlightEvent, "minutes" | "source"> {
  const d = (entry.data ?? {}) as Record<string, unknown>;
  const reasons = Array.isArray(d.reasons) ? d.reasons.map(String) : typeof d.reason === "string" ? [d.reason] : [];
  const base = { at: entry.at };
  if (isGateKind(entry.kind)) {
    return { ...base, lane: "runner", tone: VERDICT_TONE[String(d.verdict)] ?? "refused", title: `${gateTitle(entry.kind, d)} ${String(d.verdict ?? "")}`, detail: [...reasons, `head ${short(d.head)}`] };
  }
  switch (entry.kind) {
    case "docked":
      return { ...base, lane: "capcom", tone: "done", title: "Docked", detail: [`on ${String(d.branch ?? "")} from ${short(d.baseSha)}`, `packed for ${String(d.crewHarness ?? "")}`, ...(kit ? [`Kit: ${texts(kit.flightRules).length} Flight Rules, ${texts(kit.principles).length} Principles, ${String(kit.profile)}`] : [])] };
    case "approved":
      return { ...base, lane: "flight-director", tone: "done", title: `Pre-launch approved · Scope Lock ${String(d.id ?? "")}`, detail: [`allowed ${texts(d.allowedFiles).join(", ")}`] };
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
