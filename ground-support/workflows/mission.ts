import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { PinnedStation, Profile } from "../runner/catalog.ts";
import type { Dock } from "../runner/dock.ts";
import { type HoldPolicy, isHoldPolicy } from "../runner/policy.ts";
import { runCheck } from "../runner/run-check.ts";
import type { MissionStatus } from "../runner/status.ts";
import { buildDockArgs, type DockedInfo, type McResult, missionProgram, type MissionOutcome, type MissionPayload, type ReviewVerdict, type ThreadTurnResult, type WorkflowOp } from "./engine.ts";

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
  Array: (item: unknown) => unknown;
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
const MC_TS = join(HOME, "ground-support", "runner", "mc.ts");
const THREAD_TIMEOUT_MS = 30 * 60 * 1000;
const CMD_TIMEOUT_MS = 10 * 60 * 1000;

function envMap(): Record<string, string> {
  return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

function findT3(): string {
  const envPath = process.env.T3CODE_CLI_PATH;
  if (envPath && existsSync(envPath)) return envPath;
  const bin = join(homedir(), ".t3", "bin", process.platform === "win32" ? "t3.cmd" : "t3");
  return existsSync(bin) ? bin : "t3";
}

async function runCommand(command: string, args: readonly string[], input?: string, timeoutMs = CMD_TIMEOUT_MS): Promise<McResult> {
  const result = await runCheck({
    name: command,
    argv: [command, ...args],
    cwd: HOME,
    env: envMap(),
    timeoutMs,
    outputCapBytes: 4 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  });
  if (result.outcome === "passed") {
    return { exitCode: 0, stdout: result.output.stdout.trim() };
  }
  if (result.outcome === "failed") {
    const out = `${result.output.stdout.trim()}${result.output.stderr.trim() ? `\n${result.output.stderr.trim()}` : ""}`.trim();
    return { exitCode: result.exitCode ?? 1, stdout: out };
  }
  if (result.outcome === "timed-out") {
    return { exitCode: 124, stdout: `command timed out after ${timeoutMs}ms` };
  }
  return { exitCode: 1, stdout: result.reason };
}

function runMc(argv: readonly string[]): Promise<McResult> {
  return runCommand(process.execPath, [MC_TS, ...argv]);
}

function roleFlags(role: string): string[] {
  const roster = JSON.parse(readFileSync(join(HOME, "ground-support", "crew-roster.json"), "utf8")) as Record<string, { harness?: string; model?: string; options?: Record<string, string> }>;
  const entry = roster[role];
  if (!entry?.harness || !entry.model) {
    throw new Error(`Crew Roster has no entry for role ${role}`);
  }
  const provider = PROVIDERS[entry.harness];
  if (!provider) {
    throw new Error(`unknown T3 provider for harness ${entry.harness}`);
  }
  const flags = ["--provider", provider, "--model", entry.model];
  for (const [k, v] of Object.entries(entry.options ?? {})) {
    flags.push("--option", `${k}=${v}`);
  }
  return flags;
}

function withSchemaFile<T>(schema: Record<string, unknown> | undefined, fn: (flag: string[]) => Promise<T>): Promise<T> {
  if (!schema) return fn([]);
  const dir = join(tmpdir(), "mc-workflow-schemas");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `schema-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  writeFileSync(file, JSON.stringify(schema));
  return fn(["--output-schema", file]);
}

function parseThreadOutput<T>(raw: string): ThreadTurnResult<T> {
  const parsed = JSON.parse(raw) as { threadId?: string; thread?: { threadId?: string }; id?: string; output?: T; text?: string; reply?: string };
  const threadId = parsed.threadId ?? parsed.thread?.threadId ?? parsed.id ?? "";
  return { threadId, output: parsed.output, text: parsed.text ?? parsed.reply ?? "" };
}

async function assembleReport(missionId: string, dockPath: string, outcome: string, detail: string): Promise<void> {
  const statusRes = await runMc(["status", missionId, "--json"]);
  const status = statusRes.exitCode === 0 ? (JSON.parse(statusRes.stdout) as MissionStatus) : undefined;
  const lines = [
    "# Mission Report",
    "",
    `Mission:        ${missionId}`,
    `Outcome:        ${outcome} (${detail})`,
    `Profile:        ${status?.profile ?? "unknown"}`,
    `Payload:        PR #${status?.pullRequest ?? "none"}, HEAD ${status?.head ?? "none"}, merged ${status?.landed?.mergedSha ?? "not landed"} (${status?.landed?.mergedBy ?? "none"})`,
    `Threads:        ${JSON.stringify(status?.threads ?? {})}`,
    `Workflow run:   ${status?.workflowRunId ?? "none"}`,
    `Known limits:   Crew runs in T3 environment; checks verified outside the Crew on clean checkouts.`,
    `Proposals:      none`,
    "",
  ];
  mkdirSync(join(dockPath, ".mission"), { recursive: true });
  writeFileSync(join(dockPath, ".mission", "mission-report.md"), lines.join("\n"));
}

async function executeOp(op: Exclude<WorkflowOp, { readonly op: "title" | "ask" }>): Promise<unknown> {
  const t3 = findT3();
  switch (op.op) {
    case "dock": {
      const res = await runMc(buildDockArgs(op.payload));
      if (res.exitCode !== 0) throw new Error(`mc dock failed: ${res.stdout}`);
      const state = JSON.parse(readFileSync(join(RECORDS_ROOT, op.payload.missionId, "state.json"), "utf8")) as {
        dock: Dock;
        profile: Profile;
        pinnedStation: PinnedStation;
      };
      const lines = res.stdout.split(/\r?\n/);
      const marker = lines.indexOf("the Crew's kickoff, to send verbatim as its first message:");
      const kickoff = marker === -1 ? [] : lines.slice(marker + 1);
      const info: DockedInfo = { dock: state.dock, profile: state.profile, station: state.pinnedStation, kickoff };
      return info;
    }
    case "mc":
      return runMc(op.argv);
    case "status": {
      const res = await runMc(["status", op.missionId, "--json"]);
      if (res.exitCode !== 0) throw new Error(`mc status failed: ${res.stdout}`);
      return JSON.parse(res.stdout) as MissionStatus;
    }
    case "add-project": {
      const res = await runCommand(t3, ["project", "add", "--title", op.title, op.dockPath]);
      if (res.exitCode !== 0 && !/already/i.test(res.stdout)) throw new Error(`t3 project add failed: ${res.stdout}`);
      return true;
    }
    case "remove-project": {
      await runCommand(t3, ["project", "remove", "--force", op.dockPath]);
      return true;
    }
    case "start-thread":
      return withSchemaFile(op.schema, async (schemaFlags) => {
        const res = await runCommand(t3, ["thread", "start", "--title", op.title, ...roleFlags(op.role), ...schemaFlags, "--wait", "--json", op.projectPath, "-"], op.prompt, THREAD_TIMEOUT_MS);
        if (res.exitCode !== 0) throw new Error(`t3 thread start failed: ${res.stdout}`);
        return parseThreadOutput(res.stdout);
      });
    case "send-thread":
      return withSchemaFile(op.schema, async (schemaFlags) => {
        const res = await runCommand(t3, ["thread", "send", ...schemaFlags, "--wait", "--json", op.threadId, "-"], op.prompt, THREAD_TIMEOUT_MS);
        if (res.exitCode !== 0) throw new Error(`t3 thread send failed: ${res.stdout}`);
        return parseThreadOutput(res.stdout);
      });
    case "write-verdict": {
      const path = join(RECORDS_ROOT, op.missionId, `review-verdict-${op.round}.json`);
      mkdirSync(join(RECORDS_ROOT, op.missionId), { recursive: true });
      writeFileSync(path, `${JSON.stringify(op.verdict as ReviewVerdict, null, 2)}\n`);
      return path;
    }
    case "write-report":
      await assembleReport(op.missionId, op.dockPath, op.outcome, op.detail);
      return true;
  }
}

export default T3.workflow(
  "mission",
  {
    version: 1,
    payload: Schema.Struct({
      missionId: Schema.String,
      station: Schema.String,
      briefPath: Schema.String,
      profile: Schema.optional(Schema.String),
      preLaunch: Schema.optional(Schema.String),
      land: Schema.optional(Schema.String),
      capcomThreadId: Schema.optional(Schema.String),
      allowedFiles: Schema.optional(Schema.Array(Schema.String)),
    }),
  },
  Effect.fn(function* (raw: Record<string, unknown>) {
    const payload: MissionPayload = {
      missionId: String(raw.missionId),
      station: String(raw.station),
      briefPath: String(raw.briefPath),
      profile: typeof raw.profile === "string" ? raw.profile : undefined,
      preLaunch: isHoldPolicy(raw.preLaunch) ? (raw.preLaunch as HoldPolicy) : undefined,
      land: isHoldPolicy(raw.land) ? (raw.land as HoldPolicy) : undefined,
      capcomThreadId: typeof raw.capcomThreadId === "string" ? raw.capcomThreadId : undefined,
      allowedFiles: Array.isArray(raw.allowedFiles) ? raw.allowedFiles.map(String) : undefined,
    };
    const program = missionProgram(payload, HOME);
    let stepResult: unknown = undefined;
    while (true) {
      const next = program.next(stepResult);
      if (next.done) {
        return next.value as MissionOutcome;
      }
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
        stepResult = yield* T3.step(op.name, { returns: Schema.Unknown }, Effect.promise(() => executeOp(op)));
      }
    }
  }),
);
