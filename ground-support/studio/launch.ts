import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { isHoldPolicy } from "../runner/policy.ts";
import { runCheck } from "../runner/run-check.ts";
import { type ChecklistItem, inspectStation } from "./commission.ts";
import { ItemError } from "./items.ts";
import type { Proposal } from "./proposals.ts";
import { MISSION_ID, stationCatalog, type StationEntry } from "./skyport.ts";

export type LaunchRecord = { readonly threadId: string; readonly title: string; readonly station: string; readonly missionId?: string; readonly request: string; readonly at: string };
export type ThreadView =
  | { readonly threadId: string; readonly title: string | null; readonly status: string | null; readonly latest: { readonly role: string; readonly text: string } | null }
  | { readonly threadId: string; readonly text: string };
export type Launcher = { readonly root: string; readonly env: Readonly<Record<string, string>>; readonly file: string };

export const MISSING_CLI = "T3's command-line tool wasn't found; open T3 Code once, or set T3CODE_CLI_PATH";
const PROVIDERS: Readonly<Record<string, string>> = { "claude-code": "claudeAgent", codex: "codex", antigravity: "antigravity", "grok-build": "cursor", cursor: "cursor", muse: "muse" };
const TIMEOUT_MS = 60_000;
const TITLE_WORDS = 6;
const TITLE_CHARS = 60;

const envValue = (env: Readonly<Record<string, string>>, key: string): string | undefined => {
  const match = Object.keys(env).find((name) => name.toUpperCase() === key);
  return match === undefined || env[match] === "" ? undefined : env[match];
};

export function findT3(env: Readonly<Record<string, string>>): string | undefined {
  const given = envValue(env, "T3CODE_CLI_PATH");
  if (given !== undefined && existsSync(given)) return given;
  const windows = process.platform === "win32";
  const names = windows ? (envValue(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean).map((ext) => `t3${ext.toLowerCase()}`) : ["t3"];
  for (const dir of (envValue(env, "PATH") ?? "").split(delimiter).filter(Boolean)) {
    const found = names.map((name) => join(dir, name)).find((path) => existsSync(path));
    if (found !== undefined) return found;
  }
  const home = envValue(env, windows ? "USERPROFILE" : "HOME") ?? homedir();
  const fallback = join(home, ".t3", "bin", windows ? "t3.cmd" : "t3");
  return existsSync(fallback) ? fallback : undefined;
}

export function capcomFlags(root: string): string[] {
  const roster = JSON.parse(readFileSync(join(root, "ground-support", "crew-roster.json"), "utf8")) as { capcom?: { harness?: unknown; model?: unknown; options?: Record<string, string> } };
  const harness = String(roster.capcom?.harness ?? "");
  const provider = PROVIDERS[harness];
  if (provider === undefined) throw new ItemError(`the Crew Roster gives CAPCOM a harness T3 doesn't know: ${harness || "none"}`);
  if (typeof roster.capcom?.model !== "string" || roster.capcom.model === "") throw new ItemError("the Crew Roster gives CAPCOM no model");
  const flags = ["--provider", provider, "--model", roster.capcom.model];
  for (const [key, value] of Object.entries(roster.capcom?.options ?? {})) {
    flags.push("--option", `${key}=${value}`);
  }
  return flags;
}

export type LaunchOptions = {
  readonly profile?: string | undefined;
  readonly preLaunch?: string | undefined;
  readonly land?: string | undefined;
};

export function capcomMessage(request: string, station: string, missionId?: string, options?: LaunchOptions): string {
  const lines = [request.trim()];
  const name = station.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(request)) lines.push(`Station: ${station}`);
  if (missionId !== undefined) lines.push(`Use mission id ${missionId}.`);
  if (options?.profile) lines.push(`Profile: ${options.profile}`);
  if (options?.preLaunch) lines.push(`Pre-launch hold: ${options.preLaunch}`);
  if (options?.land) lines.push(`Land hold: ${options.land}`);
  return lines.join("\n");
}

export function capcomTitle(request: string, missionId?: string): string {
  if (missionId !== undefined) return `CAPCOM: ${missionId}`;
  const words = (request.trim().split(/\r?\n/)[0] ?? "").split(/\s+/).filter(Boolean);
  const title = `CAPCOM: ${words.slice(0, TITLE_WORDS).join(" ")}${words.length > TITLE_WORDS ? "…" : ""}`;
  return title.length > TITLE_CHARS ? `${title.slice(0, TITLE_CHARS - 1)}…` : title;
}

export function readLaunches(file: string): LaunchRecord[] {
  if (!existsSync(file)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (Array.isArray(parsed)) return parsed as LaunchRecord[];
  } catch {}
  renameSync(file, `${file}.unreadable-${Date.now()}`);
  return [];
}

function writeLaunches(file: string, launches: readonly LaunchRecord[]): void {
  writeFileSync(`${file}.tmp`, `${JSON.stringify(launches, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

async function t3(launcher: Launcher, args: string[], input = ""): Promise<string> {
  const cli = findT3(launcher.env);
  if (cli === undefined) throw new ItemError(MISSING_CLI);
  const result = await runCheck({ name: "t3", argv: [cli, ...args], cwd: launcher.root, env: launcher.env, timeoutMs: TIMEOUT_MS, outputCapBytes: 1024 * 1024, input });
  const command = `t3 ${args.slice(0, 2).join(" ")}`;
  if (result.outcome === "not-started") throw new Error(`${command} didn't start: ${result.reason}`);
  if (result.outcome === "timed-out") throw new Error(`${command} timed out after ${TIMEOUT_MS / 1000}s`);
  if (result.outcome === "failed") throw new Error(`${command} failed: ${(result.output.stderr.trim() || result.output.stdout.trim()).split(/\r?\n/).slice(0, 3).join(" ") || `exit ${result.exitCode}`}`);
  return result.output.stdout.trim();
}

const parse = (text: string): Record<string, unknown> | undefined => {
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

function catalogEntry(launcher: Launcher, station: string): StationEntry {
  const entry = stationCatalog(join(launcher.root, "stations")).find((candidate) => candidate.name === station);
  if (entry === undefined) throw new ItemError(`the Station Catalog has no entry named ${station || "(none)"}`);
  return entry;
}


export function commissioningRequest(station: string, checklist: readonly ChecklistItem[]): string {
  return [`Commission ${station} by Station Upkeep.`, ...checklist.filter((check) => !check.ok).map((check) => `- ${check.label}: ${check.detail}`)].join("\n");
}

export function upkeepRequest(proposal: Proposal, report: string): string {
  return `Station Upkeep for ${proposal.station}: ${proposal.text}\nIt comes from the Mission Report of ${proposal.missionId}: ${report}`;
}

export async function launchMission(launcher: Launcher, input: Record<string, unknown>, at: Date = new Date()): Promise<{ threadId: string; title: string }> {
  const station = String(input.station ?? "").trim();
  if (!catalogEntry(launcher, station).commissioned) throw new ItemError(`${station} isn't commissioned; commission it before launching a mission there`);
  const request = String(input.request ?? "").trim();
  if (request === "") throw new ItemError("the request is empty; say what CAPCOM should do");
  const given = String(input.missionId ?? "").trim();
  if (given !== "" && !MISSION_ID.test(given)) throw new ItemError("a mission id is lowercase letters, digits and hyphens, at most 40, like fix-nav-404");
  const profile = String(input.profile ?? "").trim();
  if (profile !== "" && !/^[a-z0-9][a-z0-9-]*$/.test(profile)) throw new ItemError(`invalid Profile name: ${profile}`);
  const preLaunch = String(input.preLaunch ?? "").trim();
  if (preLaunch !== "" && !isHoldPolicy(preLaunch)) throw new ItemError(`invalid pre-launch hold policy: ${preLaunch}`);
  const land = String(input.land ?? "").trim();
  if (land !== "" && !isHoldPolicy(land)) throw new ItemError(`invalid land hold policy: ${land}`);
  const options: LaunchOptions = {
    ...(profile ? { profile } : {}),
    ...(preLaunch ? { preLaunch } : {}),
    ...(land ? { land } : {}),
  };
  return startCapcom(launcher, station, request, given === "" ? undefined : given, at, options);
}

async function startCapcom(launcher: Launcher, station: string, request: string, missionId: string | undefined, at: Date, options?: LaunchOptions): Promise<{ threadId: string; title: string }> {
  const title = capcomTitle(request, missionId);
  const out = await t3(launcher, ["thread", "start", "--title", title, ...capcomFlags(launcher.root), "--json", launcher.root, "-"], capcomMessage(request, station, missionId, options));
  const json = parse(out);
  const threadId = [json?.threadId, (json?.thread as Record<string, unknown> | undefined)?.threadId, json?.id].find((id) => typeof id === "string" && id !== "") as string | undefined
    ?? /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(out)?.[0];
  if (threadId === undefined) throw new Error(`t3 thread start printed no thread id: ${out.slice(0, 200)}`);
  const record: LaunchRecord = { threadId, title, station, ...(missionId === undefined ? {} : { missionId }), request, at: at.toISOString() };
  writeLaunches(launcher.file, [...readLaunches(launcher.file), record]);
  return { threadId, title };
}

export async function launchCommissioning(
  launcher: Launcher,
  input: Record<string, unknown>,
  at: Date = new Date(),
): Promise<{ runId: string; station: string; checklist: ChecklistItem[] }> {
  const station = String(input.station ?? "").trim();
  const entry = catalogEntry(launcher, station);
  if (entry.sim) throw new ItemError(`${station} is a Sim Station; Station Upkeep never runs there`);
  if (entry.commissioned) throw new ItemError(`${station} is already commissioned`);
  const checklist = await inspectStation(launcher.root, station, launcher.env);
  if (checklist.every((check) => check.ok)) throw new ItemError(`every Commissioning check passes on ${station}; press Commission`);
  const stamp = at.toISOString().replace(/\D/g, "").slice(0, 14);
  const key = `commission-${station}-${stamp}`;
  const out = await t3(launcher, ["workflow", "start", "commission", "--key", key, "--input", JSON.stringify({ station, slug: key }), "--json"]);
  const json = parse(out);
  const runId = [json?.runId, (json?.run as Record<string, unknown> | undefined)?.runId, json?.id].find((id) => typeof id === "string" && id !== "") as string | undefined
    ?? /[0-9a-f]{16,}/i.exec(out)?.[0];
  if (runId === undefined) throw new Error(`t3 workflow start printed no run id: ${out.slice(0, 200)}`);
  return { runId, station, checklist };
}

export async function launchUpkeep(launcher: Launcher, proposals: readonly Proposal[], flightRecordsRoot: string, input: Record<string, unknown>): Promise<{ threadId: string; title: string }> {
  const proposal = proposals.find((candidate) => candidate.id === input.id);
  if (proposal === undefined) throw new ItemError(`the Proposal Backlog has no proposal ${String(input.id ?? "(none)")}`);
  if (proposal.kind !== "station-module" || proposal.state !== "accepted") throw new ItemError("Launch upkeep takes an accepted Station Module Proposal");
  if (catalogEntry(launcher, proposal.station).sim) throw new ItemError(`${proposal.station} is a Sim Station; Station Upkeep never runs there`);
  return launchMission(launcher, { station: proposal.station, request: upkeepRequest(proposal, join(flightRecordsRoot, proposal.missionId, "mission", "mission-report.md")) });
}

function known(launcher: Launcher, threadId: unknown): string {
  const id = String(threadId ?? "");
  if (!readLaunches(launcher.file).some((launch) => launch.threadId === id)) throw new ItemError(`no launch from the Studio started thread ${id || "(none)"}`);
  return id;
}

export async function messageCapcom(launcher: Launcher, input: Record<string, unknown>): Promise<{ threadId: string; sent: true }> {
  const threadId = known(launcher, input.threadId);
  const text = String(input.text ?? "").trim();
  if (text === "") throw new ItemError("the message is empty");
  await t3(launcher, ["thread", "send", threadId, "-"], text);
  return { threadId, sent: true };
}

export async function showThread(launcher: Launcher, threadId: unknown): Promise<ThreadView> {
  const id = known(launcher, threadId);
  const out = await t3(launcher, ["thread", "show", id, "--json", "--messages", "1"]);
  const json = parse(out);
  if (json === undefined) return { threadId: id, text: out };
  const thread = (json.thread ?? {}) as Record<string, unknown>;
  const messages = Array.isArray(json.messages) ? (json.messages as Record<string, unknown>[]) : [];
  const last = messages.at(-1);
  return {
    threadId: id,
    title: typeof thread.title === "string" ? thread.title : null,
    status: typeof thread.status === "string" ? thread.status : null,
    latest: last === undefined ? null : { role: String(last.role ?? ""), text: String(last.text ?? "") },
  };
}
