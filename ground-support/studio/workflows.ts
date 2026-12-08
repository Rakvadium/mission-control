import { runCheck } from "../runner/run-check.ts";
import { ItemError } from "./items.ts";
import { findT3, MISSING_CLI } from "./launch.ts";

export type WorkflowQuestionChoice = string | { readonly value: string; readonly label?: string; readonly requireReason?: boolean };

export type WorkflowQuestion = {
  readonly runId: string;
  readonly name: string;
  readonly request: {
    readonly kind?: string;
    readonly title: string;
    readonly choices: readonly WorkflowQuestionChoice[];
    readonly choiceDetails?: readonly { readonly value: string; readonly requireReason?: boolean }[];
    readonly links?: readonly { readonly label: string; readonly url: string }[];
  };
  readonly askedAt: string;
};

export type WorkflowStepView = {
  readonly name: string;
  readonly kind: string;
  readonly status: string;
  readonly threadId: string | null;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
};

export type WorkflowRunView = {
  readonly run: {
    readonly runId: string;
    readonly workflow: string;
    readonly title: string;
    readonly status: string;
    readonly detail: string | null;
    readonly startedAt: string;
    readonly updatedAt: string;
    readonly endedAt: string | null;
  };
  readonly steps: readonly WorkflowStepView[];
};

const TIMEOUT_MS = 15_000;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

async function runT3(root: string, env: Readonly<Record<string, string>>, args: readonly string[]): Promise<string> {
  const cli = findT3(env);
  if (cli === undefined) throw new ItemError(MISSING_CLI);
  const result = await runCheck({ name: "t3", argv: [cli, ...args], cwd: root, env, timeoutMs: TIMEOUT_MS, outputCapBytes: 1024 * 1024 });
  if (result.outcome !== "passed") {
    const detail = result.outcome === "failed" ? (result.output.stderr.trim() || result.output.stdout.trim()).split(/\r?\n/).slice(0, 2).join(" ") : result.outcome;
    throw new Error(`t3 ${args.slice(0, 2).join(" ")} failed: ${detail}`);
  }
  return result.output.stdout.trim();
}

export async function listWorkflowQuestions(root: string, env: Readonly<Record<string, string>>): Promise<WorkflowQuestion[]> {
  try {
    const out = await runT3(root, env, ["workflow", "questions", "--json"]);
    if (out === "") return [];
    const parsed: unknown = JSON.parse(out);
    return Array.isArray(parsed) ? (parsed as WorkflowQuestion[]) : [];
  } catch {
    return [];
  }
}

export async function showWorkflowRun(root: string, env: Readonly<Record<string, string>>, runId: unknown): Promise<WorkflowRunView> {
  const id = String(runId ?? "").trim();
  if (!SAFE_ID.test(id)) throw new ItemError("invalid workflow run id");
  const out = await runT3(root, env, ["workflow", "show", id, "--json"]);
  return JSON.parse(out) as WorkflowRunView;
}

export async function answerWorkflowHold(
  root: string,
  env: Readonly<Record<string, string>>,
  input: Record<string, unknown>,
): Promise<{ readonly delivered: true; readonly runId: string; readonly wait: string; readonly choice: string }> {
  const runId = String(input.runId ?? "").trim();
  const wait = String(input.wait ?? "").trim();
  const choice = String(input.choice ?? "").trim();
  const reason = typeof input.reason === "string" && input.reason.trim() !== "" ? input.reason.trim() : undefined;
  if (!SAFE_ID.test(runId)) throw new ItemError("invalid workflow run id");
  if (!SAFE_ID.test(wait)) throw new ItemError("invalid workflow wait name");
  if (choice === "") throw new ItemError("choice is required");
  const payload = JSON.stringify(reason === undefined ? { choice } : { choice, reason });
  await runT3(root, env, ["workflow", "signal", "--run", runId, "--wait", wait, payload]);
  return { delivered: true, runId, wait, choice };
}
