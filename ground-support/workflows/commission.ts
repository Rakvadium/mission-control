import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { jsonBlock } from "../runner/catalog.ts";
import { runCheck } from "../runner/run-check.ts";
import { type CatalogUpdate, commissionStation, inspectStation, mergeCatalogUpdate } from "../studio/commission.ts";
import {
  type CommissionCrewOutput,
  type CommissionOp,
  type CommissionOutcome,
  type CommissionPayload,
  commissionProgram,
  type CommissionStateRecord,
  type FinishResult,
  type PreparedWorktree,
  type PushPrResult,
} from "./commission-engine.ts";
import type { McResult, ThreadTurnResult } from "./engine.ts";

declare const T3: {
  workflow: (name: string, options: unknown, body: unknown) => unknown;
  step: (name: string, options: unknown, effect: unknown) => Iterable<unknown, unknown>;
  ask: (name: string, options: unknown) => Iterable<unknown, unknown>;
  title: (text: string) => Iterable<unknown, void>;
  stop: (reason: string) => Iterable<unknown, never>;
};
declare const Effect: {
  fn: <A extends readonly unknown[], R>(body: (...args: A) => Generator<unknown, R, unknown>) => (...args: A) => unknown;
  promise: <T>(fn: () => Promise<T>) => unknown;
};
declare const Schema: {
  Struct: (fields: Record<string, unknown>) => unknown;
  String: unknown;
  Unknown: unknown;
  optional: (schema: unknown) => unknown;
};
declare const Option: {
  isSome: <T>(value: unknown) => value is { readonly value: T };
};

const PROVIDERS: Readonly<Record<string, string>> = {
  "claude-code": "claudeAgent",
  codex: "codex",
  antigravity: "antigravity",
  "grok-build": "cursor",
  cursor: "cursor",
  muse: "muse",
};

const HOME = resolve(import.meta.dirname, "..", "..");
const RECORDS_ROOT = resolve(HOME, "..", "flight-records");
const DOCKS_ROOT = resolve(HOME, "..", "docks");
const COMMISSION_DIR = join(RECORDS_ROOT, "_commissioning");
const THREAD_TIMEOUT_MS = 45 * 60 * 1000;
const CMD_TIMEOUT_MS = 5 * 60 * 1000;

function envMap(): Record<string, string> {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    GIT_TERMINAL_PROMPT: "0",
  };
}

function findT3(): string {
  const envPath = process.env.T3CODE_CLI_PATH;
  if (envPath && existsSync(envPath)) return envPath;
  const bin = join(homedir(), ".t3", "bin", process.platform === "win32" ? "t3.cmd" : "t3");
  return existsSync(bin) ? bin : "t3";
}

async function runCommand(command: string, args: readonly string[], cwd = HOME, input?: string, timeoutMs = CMD_TIMEOUT_MS): Promise<McResult> {
  const result = await runCheck({
    name: command,
    argv: [command, ...args],
    cwd,
    env: envMap(),
    timeoutMs,
    outputCapBytes: 4 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  });
  if (result.outcome === "passed") return { exitCode: 0, stdout: result.output.stdout.trim() };
  if (result.outcome === "failed") {
    const out = `${result.output.stdout.trim()}${result.output.stderr.trim() ? `\n${result.output.stderr.trim()}` : ""}`.trim();
    return { exitCode: result.exitCode ?? 1, stdout: out };
  }
  if (result.outcome === "timed-out") return { exitCode: 124, stdout: `command timed out after ${timeoutMs}ms` };
  return { exitCode: 1, stdout: result.reason };
}

function roleFlags(role: string): string[] {
  const roster = JSON.parse(readFileSync(join(HOME, "ground-support", "crew-roster.json"), "utf8")) as Record<string, { harness?: string; model?: string; options?: Record<string, string> }>;
  const entry = roster[role];
  if (!entry?.harness || !entry.model) throw new Error(`Crew Roster has no entry for role ${role}`);
  const provider = PROVIDERS[entry.harness];
  if (!provider) throw new Error(`unknown T3 provider for harness ${entry.harness}`);
  const flags = ["--provider", provider, "--model", entry.model];
  for (const [k, v] of Object.entries(entry.options ?? {})) flags.push("--option", `${k}=${v}`);
  return flags;
}

async function withSchemaFile<T>(schema: Record<string, unknown> | undefined, fn: (flag: string[]) => Promise<T>): Promise<T> {
  if (!schema) return fn([]);
  const dir = join(tmpdir(), "mc-workflow-schemas");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `schema-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  writeFileSync(file, JSON.stringify(schema));
  try {
    return await fn(["--output-schema", file]);
  } finally {
    try {
      unlinkSync(file);
    } catch {
    }
  }
}

function parseJsonLoose(raw: string): unknown {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start !== -1 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error(`could not parse JSON output: ${trimmed.slice(0, 200)}`);
  }
}

function isCatalogUpdate(value: unknown): value is CatalogUpdate {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return Array.isArray(v.env) && Array.isArray(v.testPaths) && Array.isArray(v.setup) && Array.isArray(v.checks);
}

function extractCommissionOutput(text: string): CommissionCrewOutput | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const matches = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1]!.trim());
  const candidates = [...matches, ...(trimmed.startsWith("{") && trimmed.endsWith("}") ? [trimmed] : [])];
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      if (isCatalogUpdate(parsed.catalog) && typeof parsed.summary === "string") {
        return {
          summary: parsed.summary,
          catalog: parsed.catalog,
          requiredChecks: Array.isArray(parsed.requiredChecks) ? parsed.requiredChecks.map(String) : [],
          reportMarkdown: typeof parsed.reportMarkdown === "string" ? parsed.reportMarkdown : trimmed,
        };
      }
      if (isCatalogUpdate(parsed)) {
        return {
          summary: "Crew completed commissioning tooling.",
          catalog: { env: parsed.env, testPaths: parsed.testPaths, setup: parsed.setup, checks: parsed.checks },
          requiredChecks: [],
          reportMarkdown: trimmed,
        };
      }
    } catch {
    }
  }
  return undefined;
}

function parseThreadOutput(raw: string): ThreadTurnResult<CommissionCrewOutput> {
  const parsed = parseJsonLoose(raw) as { threadId?: string; thread?: { threadId?: string }; id?: string; output?: CommissionCrewOutput; text?: string; reply?: string };
  const threadId = parsed.threadId ?? parsed.thread?.threadId ?? parsed.id ?? "";
  const text = parsed.text ?? parsed.reply ?? "";
  const output = parsed.output && isCatalogUpdate(parsed.output.catalog) ? parsed.output : extractCommissionOutput(text);
  return { threadId, output, text };
}

async function findCurrentRunId(t3: string, station: string): Promise<string | undefined> {
  try {
    const res = await runCommand(t3, ["workflow", "list", "--json"], HOME, undefined, 15_000);
    if (res.exitCode !== 0 || !res.stdout) return undefined;
    const runs = JSON.parse(res.stdout) as { runId?: string; workflow?: string; title?: string; status?: string }[];
    const expectedTitle = `Commission ${station}`;
    const match = runs.find((r) => r.workflow === "commission" && r.status === "running" && r.title === expectedTitle);
    return typeof match?.runId === "string" && match.runId !== "" ? match.runId : undefined;
  } catch {
    return undefined;
  }
}

function writeCommissionState(state: CommissionStateRecord, runId?: string): void {
  mkdirSync(COMMISSION_DIR, { recursive: true });
  const file = join(COMMISSION_DIR, `${state.station}.json`);
  let prevRunId: string | undefined;
  if (existsSync(file)) {
    try {
      prevRunId = (JSON.parse(readFileSync(file, "utf8")) as { runId?: string }).runId;
    } catch {
    }
  }
  const next: CommissionStateRecord = {
    ...state,
    runId: runId ?? state.runId ?? prevRunId,
    updatedAt: new Date().toISOString(),
  };
  writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

function stationFields(station: string): { repository: string; clonePath: string; baseBranch: string } {
  const raw = jsonBlock(join(HOME, "stations", `${station}.md`)) as Record<string, unknown>;
  return {
    repository: String(raw.repository ?? ""),
    clonePath: String(raw.path ?? ""),
    baseBranch: String(raw.baseBranch ?? "main"),
  };
}

function ensurePrePushHook(clonePath: string, baseBranch: string): void {
  const hooksDir = join(clonePath, ".git", "hooks");
  mkdirSync(hooksDir, { recursive: true });
  const hook = join(hooksDir, "pre-push");
  if (existsSync(hook) && /gitleaks/i.test(readFileSync(hook, "utf8"))) {
    try {
      chmodSync(hook, 0o755);
    } catch {
    }
    return;
  }
  const body = `#!/bin/sh\nexec gitleaks git --no-banner --redact --log-opts="origin/${baseBranch}..HEAD" .\n`;
  writeFileSync(hook, body);
  try {
    chmodSync(hook, 0o755);
  } catch {
  }
}

async function prepareWorktree(station: string, slug: string): Promise<PreparedWorktree> {
  const { repository, clonePath, baseBranch } = stationFields(station);
  const fetch = await runCommand("git", ["fetch", "origin"], clonePath);
  if (fetch.exitCode !== 0) throw new Error(`git fetch origin failed: ${fetch.stdout}`);
  mkdirSync(DOCKS_ROOT, { recursive: true });
  const safeSlug = slug.replace(/[^a-z0-9-]+/gi, "-").replace(/^-+|-+$/g, "") || `commission-${station}`;
  const worktreePath = join(DOCKS_ROOT, `${station}-upkeep-${safeSlug}`);
  const branch = `upkeep/${safeSlug}`;
  if (!existsSync(worktreePath)) {
    const add = await runCommand("git", ["worktree", "add", worktreePath, "-B", branch, `origin/${baseBranch}`], clonePath);
    if (add.exitCode !== 0) throw new Error(`git worktree add failed: ${add.stdout}`);
  }
  ensurePrePushHook(clonePath, baseBranch);
  return { worktreePath, branch, baseBranch, repository, clonePath };
}

async function pushAndPr(op: Extract<CommissionOp, { readonly op: "push-pr" }>): Promise<PushPrResult> {
  const dirty = await runCommand("git", ["status", "--porcelain"], op.worktreePath);
  if (dirty.exitCode !== 0) return { ok: false, error: `git status failed: ${dirty.stdout}` };
  if (dirty.stdout !== "") return { ok: false, error: `upkeep worktree has uncommitted changes:\n${dirty.stdout}` };

  const logRes = await runCommand("git", ["log", `origin/${op.baseBranch}..HEAD`, "--format=%H\t%s"], op.worktreePath);
  if (logRes.exitCode !== 0) return { ok: false, error: `git log failed: ${logRes.stdout}` };
  const commits = logRes.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [sha, ...rest] = line.split("\t");
      return { sha: (sha ?? "").slice(0, 8), subject: rest.join("\t") };
    });
  if (commits.length === 0) return { ok: false, error: `no commits on ${op.branch} ahead of origin/${op.baseBranch}` };

  const headRes = await runCommand("git", ["rev-parse", "HEAD"], op.worktreePath);
  if (headRes.exitCode !== 0) return { ok: false, error: `git rev-parse failed: ${headRes.stdout}` };
  const headSha = headRes.stdout.trim();

  const push = await runCommand("git", ["push", "-u", "origin", op.branch], op.worktreePath);
  if (push.exitCode !== 0) return { ok: false, error: push.stdout || "git push failed" };

  if (op.prNumber) {
    const edit = await runCommand("gh", ["pr", "edit", String(op.prNumber), "--body-file", "-"], op.worktreePath, op.body);
    if (edit.exitCode !== 0) return { ok: false, error: `gh pr edit failed: ${edit.stdout}` };
    const view = await runCommand("gh", ["pr", "view", String(op.prNumber), "--json", "number,url"], op.worktreePath);
    if (view.exitCode !== 0) return { ok: false, error: `gh pr view failed: ${view.stdout}` };
    const parsed = JSON.parse(view.stdout) as { number: number; url: string };
    return { ok: true, prNumber: parsed.number, prUrl: parsed.url, headSha, commits };
  }

  const existing = await runCommand("gh", ["pr", "list", "--head", op.branch, "--state", "open", "--json", "number,url"], op.worktreePath);
  if (existing.exitCode === 0 && existing.stdout) {
    try {
      const list = JSON.parse(existing.stdout) as { number: number; url: string }[];
      if (list[0]) {
        await runCommand("gh", ["pr", "edit", String(list[0].number), "--body-file", "-"], op.worktreePath, op.body);
        return { ok: true, prNumber: list[0].number, prUrl: list[0].url, headSha, commits };
      }
    } catch {
    }
  }

  const created = await runCommand(
    "gh",
    ["pr", "create", "--base", op.baseBranch, "--head", op.branch, "--title", `Station Upkeep: commissioning tooling for ${op.station}`, "--body-file", "-"],
    op.worktreePath,
    op.body,
  );
  if (created.exitCode !== 0) return { ok: false, error: created.stdout || "gh pr create failed" };
  const prUrl = created.stdout.split(/\r?\n/).map((l) => l.trim()).find((l) => /^https?:\/\//.test(l)) ?? created.stdout.trim();
  const numMatch = /\/pull\/(\d+)/.exec(prUrl);
  if (!numMatch) {
    const view = await runCommand("gh", ["pr", "view", op.branch, "--json", "number,url"], op.worktreePath);
    if (view.exitCode !== 0) return { ok: false, error: `could not determine PR number from ${prUrl}` };
    const parsed = JSON.parse(view.stdout) as { number: number; url: string };
    return { ok: true, prNumber: parsed.number, prUrl: parsed.url, headSha, commits };
  }
  return { ok: true, prNumber: Number(numMatch[1]), prUrl, headSha, commits };
}

async function discoverRequiredChecks(clonePath: string, prNumber: number): Promise<string[]> {
  const view = await runCommand("gh", ["pr", "view", String(prNumber), "--json", "statusCheckRollup"], clonePath);
  if (view.exitCode !== 0 || !view.stdout) return [];
  try {
    const parsed = JSON.parse(view.stdout) as { statusCheckRollup?: { name?: string; context?: string; __typename?: string }[] };
    const names = (parsed.statusCheckRollup ?? [])
      .filter((c) => c.__typename === "CheckRun" && typeof c.name === "string" && !/^vercel/i.test(c.name))
      .map((c) => c.name!);
    return [...new Set(names)];
  } catch {
    return [];
  }
}

async function finishCommissioning(op: Extract<CommissionOp, { readonly op: "finish-commissioning" }>): Promise<FinishResult> {
  const view = await runCommand("gh", ["pr", "view", String(op.prNumber), "--json", "state,headRefOid"], op.clonePath);
  if (view.exitCode !== 0) return { ok: false, error: `could not inspect PR #${op.prNumber}: ${view.stdout}` };
  const pr = JSON.parse(view.stdout) as { state: string; headRefOid: string };
  if (pr.state === "OPEN") {
    if (pr.headRefOid !== op.headSha) {
      return { ok: false, error: `PR #${op.prNumber} head moved from ${op.headSha.slice(0, 7)} to ${pr.headRefOid.slice(0, 7)}` };
    }
    const merged = await runCommand("gh", ["pr", "merge", String(op.prNumber), "--squash", "--delete-branch"], op.clonePath);
    if (merged.exitCode !== 0) return { ok: false, error: `could not merge PR #${op.prNumber}: ${merged.stdout}` };
  } else if (pr.state !== "MERGED") {
    return { ok: false, error: `PR #${op.prNumber} is ${pr.state}, not MERGED` };
  }

  const fetch = await runCommand("git", ["fetch", "origin"], op.clonePath);
  if (fetch.exitCode !== 0) return { ok: false, error: `git fetch failed: ${fetch.stdout}` };
  const sw = await runCommand("git", ["switch", op.baseBranch], op.clonePath);
  if (sw.exitCode !== 0) return { ok: false, error: `git switch ${op.baseBranch} failed: ${sw.stdout}` };
  const pull = await runCommand("git", ["pull", "--ff-only"], op.clonePath);
  if (pull.exitCode !== 0) return { ok: false, error: `git pull --ff-only failed: ${pull.stdout}` };

  const catalogFile = join(HOME, "stations", `${op.station}.md`);
  const updatedMarkdown = mergeCatalogUpdate(readFileSync(catalogFile, "utf8"), op.catalog);
  writeFileSync(catalogFile, updatedMarkdown);

  const contexts = op.requiredChecks.length > 0 ? [...op.requiredChecks] : await discoverRequiredChecks(op.clonePath, op.prNumber);
  if (contexts.length === 0) return { ok: false, error: "could not determine required CI check names for branch protection" };
  const protectionBody = JSON.stringify({
    required_status_checks: { strict: false, contexts },
    enforce_admins: true,
    required_pull_request_reviews: { required_approving_review_count: 0 },
    restrictions: null,
  });
  const protect = await runCommand(
    "gh",
    ["api", "-X", "PUT", `repos/${op.repository}/branches/${encodeURIComponent(op.baseBranch)}/protection`, "--input", "-"],
    op.clonePath,
    protectionBody,
  );
  if (protect.exitCode !== 0) return { ok: false, error: `branch protection failed: ${protect.stdout}` };

  const out = await commissionStation(HOME, op.station, envMap());
  if (!out.commissioned) return { ok: false, error: out.error, checklist: out.checklist };
  return { ok: true, on: out.on, checklist: out.checklist };
}

async function cleanupWorktree(op: Extract<CommissionOp, { readonly op: "cleanup" }>): Promise<void> {
  await runCommand("git", ["worktree", "remove", "--force", op.worktreePath], op.clonePath);
  if (existsSync(op.worktreePath)) {
    try {
      rmSync(op.worktreePath, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
    } catch {
      if (process.platform === "win32") {
        await runCommand("cmd", ["/c", "rd", "/s", "/q", op.worktreePath], HOME);
      }
    }
  }
  await runCommand("git", ["worktree", "prune"], op.clonePath);
  await runCommand("git", ["branch", "-D", op.branch], op.clonePath);
}

async function executeOp(op: Exclude<CommissionOp, { readonly op: "title" | "ask" }>, station: string): Promise<unknown> {
  const t3 = findT3();
  switch (op.op) {
    case "inspect":
      return inspectStation(HOME, op.station, envMap());
    case "record-state": {
      const runId = await findCurrentRunId(t3, station);
      writeCommissionState(op.state, runId);
      return true;
    }
    case "prepare-worktree":
      return prepareWorktree(op.station, op.slug);
    case "add-project": {
      const res = await runCommand(t3, ["project", "add", "--title", op.title, op.worktreePath]);
      if (res.exitCode !== 0 && !/already/i.test(res.stdout)) throw new Error(`t3 project add failed: ${res.stdout}`);
      return true;
    }
    case "remove-project":
      await runCommand(t3, ["project", "remove", "--force", op.worktreePath]);
      return true;
    case "start-thread":
      return withSchemaFile(op.schema, async (schemaFlags) => {
        const res = await runCommand(t3, ["thread", "start", "--title", op.title, ...roleFlags(op.role), ...schemaFlags, "--wait", "--json", op.projectPath, "-"], HOME, op.prompt, THREAD_TIMEOUT_MS);
        if (res.exitCode !== 0) throw new Error(`t3 thread start failed: ${res.stdout}`);
        return parseThreadOutput(res.stdout);
      });
    case "send-thread":
      return withSchemaFile(op.schema, async (schemaFlags) => {
        const res = await runCommand(t3, ["thread", "send", ...schemaFlags, "--wait", "--json", op.threadId, "-"], HOME, op.prompt, THREAD_TIMEOUT_MS);
        if (res.exitCode !== 0) throw new Error(`t3 thread send failed: ${res.stdout}`);
        return parseThreadOutput(res.stdout);
      });
    case "push-pr":
      return pushAndPr(op);
    case "finish-commissioning":
      return finishCommissioning(op);
    case "direct-commission": {
      const out = await commissionStation(HOME, op.station, envMap());
      return out.commissioned ? { ok: true, on: out.on, checklist: out.checklist } : { ok: false, error: out.error, checklist: out.checklist };
    }
    case "cleanup":
      await cleanupWorktree(op);
      return true;
  }
}

export default T3.workflow(
  "commission",
  {
    version: 1,
    payload: Schema.Struct({
      station: Schema.String,
      slug: Schema.optional(Schema.String),
    }),
  },
  Effect.fn(function* (raw: Record<string, unknown>) {
    const payload: CommissionPayload = {
      station: String(raw.station),
      slug: typeof raw.slug === "string" && raw.slug !== "" ? raw.slug : undefined,
    };
    const program = commissionProgram(payload, HOME);
    let stepResult: unknown = undefined;
    while (true) {
      const next = program.next(stepResult);
      if (next.done) return next.value as CommissionOutcome;
      const op = next.value;
      if (op.op === "title") {
        yield* T3.title(op.text);
        stepResult = undefined;
      } else if (op.op === "ask") {
        const answer = yield* T3.ask(op.name, {
          kind: op.kind,
          title: op.title,
          ...(op.links ? { links: op.links } : {}),
          choices: op.choices,
        });
        stepResult = Option.isSome<{ choice: string; reason?: string }>(answer) ? answer.value : undefined;
      } else {
        stepResult = yield* T3.step(op.name, { returns: Schema.Unknown }, Effect.promise(() => executeOp(op, payload.station)));
      }
    }
  }),
);
