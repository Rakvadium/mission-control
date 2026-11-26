import type { CatalogCheck } from "./catalog.ts";
import { type CheckResult, runCheck } from "./run-check.ts";

export type CaseMode = "only" | "except";

export type CaseOutcome = "passed" | "failed" | "no-match" | "setup-error";

export type CaseRequest = {
  readonly check: CatalogCheck;
  readonly mode: CaseMode;
  readonly file: string;
  readonly name: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
};

export type CaseResult = { readonly outcome: CaseOutcome; readonly result: CheckResult };

const BY_EXIT_CODE: Readonly<Record<number, CaseOutcome>> = { 0: "passed", 10: "failed", 11: "no-match", 12: "setup-error" };

export async function runCase(request: CaseRequest): Promise<CaseResult> {
  const { check } = request;
  if (check.cases === undefined) {
    throw new Error(`check ${check.name} declares no cases command, so it can't run a single test`);
  }
  const result = await runCheck({
    name: `${check.name}:${request.mode}`,
    argv: [...check.cases, request.mode, request.file, request.name],
    cwd: request.cwd,
    env: request.env,
    timeoutMs: check.timeoutMs,
    outputCapBytes: check.outputCapBytes,
  });
  return { outcome: outcomeOf(result), result };
}

function outcomeOf(result: CheckResult): CaseOutcome {
  if (result.outcome === "passed") {
    return "passed";
  }
  if (result.outcome !== "failed" || result.exitCode === null) {
    return "setup-error";
  }
  return BY_EXIT_CODE[result.exitCode] ?? "setup-error";
}
