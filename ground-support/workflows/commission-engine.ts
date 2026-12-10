import type { CatalogUpdate, ChecklistItem } from "../studio/commission.ts";
import type { AskAnswer, AskChoice, ThreadTurnResult } from "./engine.ts";
import { COMMISSION_SCHEMA } from "./schemas.ts";

export type AskLink = { readonly label: string; readonly url: string };

export type CommissionPayload = {
  readonly station: string;
  readonly slug?: string | undefined;
};

export type CommissionCrewOutput = {
  readonly summary: string;
  readonly catalog: CatalogUpdate;
  readonly requiredChecks: readonly string[];
  readonly reportMarkdown: string;
};

export type PreparedWorktree = {
  readonly worktreePath: string;
  readonly branch: string;
  readonly baseBranch: string;
  readonly repository: string;
  readonly clonePath: string;
};

export type PushPrResult = {
  readonly ok: boolean;
  readonly prNumber?: number | undefined;
  readonly prUrl?: string | undefined;
  readonly headSha?: string | undefined;
  readonly commits?: readonly { readonly sha: string; readonly subject: string }[] | undefined;
  readonly error?: string | undefined;
};

export type FinishResult = {
  readonly ok: boolean;
  readonly on?: string | undefined;
  readonly checklist?: readonly ChecklistItem[] | undefined;
  readonly error?: string | undefined;
};

export type CommissionPhase =
  | "inspecting"
  | "preparing"
  | "crew"
  | "pushing"
  | "hold"
  | "finishing"
  | "commissioned"
  | "aborted"
  | "blocked";

export type CommissionStateRecord = {
  readonly station: string;
  readonly runId?: string | undefined;
  readonly phase: CommissionPhase;
  readonly detail: string;
  readonly updatedAt?: string | undefined;
  readonly worktreePath?: string | undefined;
  readonly branch?: string | undefined;
  readonly baseBranch?: string | undefined;
  readonly repository?: string | undefined;
  readonly crewThreadId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly prUrl?: string | undefined;
  readonly headSha?: string | undefined;
  readonly commits?: readonly { readonly sha: string; readonly subject: string }[] | undefined;
  readonly summary?: string | undefined;
  readonly catalog?: CatalogUpdate | undefined;
  readonly requiredChecks?: readonly string[] | undefined;
  readonly reportMarkdown?: string | undefined;
  readonly checklist?: readonly ChecklistItem[] | undefined;
  readonly error?: string | undefined;
};

export type CommissionOutcome = {
  readonly outcome: "commissioned" | "aborted" | "blocked";
  readonly station: string;
  readonly detail: string;
  readonly prUrl?: string | undefined;
};

export type CommissionOp =
  | { readonly op: "title"; readonly text: string }
  | { readonly op: "inspect"; readonly name: string; readonly station: string }
  | { readonly op: "record-state"; readonly name: string; readonly state: CommissionStateRecord }
  | { readonly op: "prepare-worktree"; readonly name: string; readonly station: string; readonly slug: string }
  | { readonly op: "add-project"; readonly name: string; readonly title: string; readonly worktreePath: string }
  | { readonly op: "remove-project"; readonly name: string; readonly worktreePath: string }
  | { readonly op: "start-thread"; readonly name: string; readonly role: "crew"; readonly title: string; readonly projectPath: string; readonly prompt: string; readonly schema: Record<string, unknown> }
  | { readonly op: "send-thread"; readonly name: string; readonly threadId: string; readonly prompt: string; readonly schema: Record<string, unknown> }
  | { readonly op: "push-pr"; readonly name: string; readonly station: string; readonly worktreePath: string; readonly branch: string; readonly baseBranch: string; readonly prNumber?: number | undefined; readonly body: string }
  | { readonly op: "finish-commissioning"; readonly name: string; readonly station: string; readonly clonePath: string; readonly baseBranch: string; readonly repository: string; readonly prNumber: number; readonly headSha: string; readonly catalog: CatalogUpdate; readonly requiredChecks: readonly string[] }
  | { readonly op: "direct-commission"; readonly name: string; readonly station: string }
  | { readonly op: "cleanup"; readonly name: string; readonly clonePath: string; readonly worktreePath: string; readonly branch: string }
  | { readonly op: "ask"; readonly name: string; readonly kind: string; readonly title: string; readonly choices: readonly AskChoice[]; readonly links?: readonly AskLink[] | undefined };

function crewInitialPrompt(station: string, worktree: PreparedWorktree, failing: readonly ChecklistItem[], homeRoot: string): string {
  const bullets = failing.map((c) => `- ${c.label}: ${c.detail}`).join("\n");
  return [
    `You are the Crew performing Station Upkeep to commission \`${station}\`.`,
    "",
    `Worktree: ${worktree.worktreePath}`,
    `Branch: ${worktree.branch} (base: ${worktree.baseBranch}, repo: ${worktree.repository})`,
    "",
    `Follow these Mission Control documents strictly:`,
    `- Procedure: ${homeRoot}/modules/procedures/station-upkeep.md`,
    `- Flight Rules: ${homeRoot}/flight-rules/`,
    `- Principles: ${homeRoot}/modules/principles/`,
    "",
    "Failing Commissioning checks:",
    bullets,
    "",
    "Rules:",
    "- Work ONLY inside the worktree above and commit your changes on its branch.",
    "- Never push, never run `gh`, and never write outside the worktree (Mission Control included).",
    "- Write no comments in any code you add or change.",
    "- Run every check you choose and prove `verify-<station>` passes on working code and fails on a deliberate break (then revert the break and leave a clean working tree).",
    "",
    "Return JSON matching the output schema:",
    "- `summary`: crisp one-paragraph summary of what you added and verified.",
    "- `catalog`: exact `env`, `testPaths`, `setup`, and `checks` (with `cases` on the test check) for `stations/" + station + ".md`. Do NOT include `repository`, `path`, `baseBranch`, or `skyport`.",
    "- `requiredChecks`: exact GitHub Actions job names from `.github/workflows/` that branch protection should require (for example `[\"Checks\", \"Secret scan\"]`).",
    "- `reportMarkdown`: your complete Markdown report (commits, proof, verify pass/fail output, and friction) to use as the pull request body.",
  ].join("\n");
}

function crewFeedbackPrompt(feedback: string, worktreePath: string): string {
  return [
    "The Flight Director or commissioning workflow requested changes before commissioning:",
    "",
    feedback,
    "",
    `Make the requested fixes in ${worktreePath}, verify everything passes, commit on the upkeep branch with a clean working tree (never push or run gh), and return the updated JSON matching the output schema.`,
  ].join("\n");
}

export function* commissionProgram(
  payload: CommissionPayload,
  homeRoot: string,
): Generator<CommissionOp, CommissionOutcome, unknown> {
  const station = payload.station;
  const slug = payload.slug ?? `commission-${station}`;

  yield { op: "title", text: `Commission ${station}` };

  const baseState: CommissionStateRecord = { station, phase: "inspecting", detail: "Running Commissioning checks" };
  yield { op: "record-state", name: "state-inspecting", state: baseState };

  const checklist = (yield { op: "inspect", name: "inspect-initial", station }) as ChecklistItem[];
  const failing = checklist.filter((c) => !c.ok);

  if (failing.length === 0) {
    yield { op: "record-state", name: "state-direct-commission", state: { ...baseState, phase: "finishing", detail: "All checks pass; marking commissioned", checklist } };
    const direct = (yield { op: "direct-commission", name: "direct-commission", station }) as FinishResult;
    if (direct.ok) {
      yield { op: "record-state", name: "state-commissioned", state: { ...baseState, phase: "commissioned", detail: `Commissioned on ${direct.on ?? "today"}`, checklist: direct.checklist ?? checklist } };
      return { outcome: "commissioned", station, detail: `commissioned on ${direct.on ?? "today"}` };
    }
    const err = direct.error ?? "commissioning refused";
    yield { op: "record-state", name: "state-blocked", state: { ...baseState, phase: "blocked", detail: err, error: err, checklist: direct.checklist ?? checklist } };
    return { outcome: "blocked", station, detail: err };
  }

  const cloneBlocker = failing.find((c) => c.id === "repository" || c.id === "base-branch");
  if (cloneBlocker) {
    const detail = `${cloneBlocker.label}: ${cloneBlocker.detail}`;
    yield { op: "record-state", name: "state-blocked", state: { ...baseState, phase: "blocked", detail, error: detail, checklist } };
    return { outcome: "blocked", station, detail };
  }

  yield { op: "record-state", name: "state-preparing", state: { ...baseState, phase: "preparing", detail: "Creating upkeep worktree and pre-push secret scan hook", checklist } };
  const worktree = (yield { op: "prepare-worktree", name: "prepare-worktree", station, slug }) as PreparedWorktree;
  yield { op: "add-project", name: "add-upkeep-project", title: `${station}-upkeep`, worktreePath: worktree.worktreePath };

  const cleanup = function* (phase: "commissioned" | "aborted", detail: string, extra: Partial<CommissionStateRecord>): Generator<CommissionOp, void, unknown> {
    yield { op: "remove-project", name: `remove-upkeep-project-${phase}`, worktreePath: worktree.worktreePath };
    yield { op: "cleanup", name: `cleanup-${phase}`, clonePath: worktree.clonePath, worktreePath: worktree.worktreePath, branch: worktree.branch };
    yield {
      op: "record-state",
      name: `state-${phase}`,
      state: {
        station,
        phase,
        detail,
        branch: worktree.branch,
        baseBranch: worktree.baseBranch,
        repository: worktree.repository,
        ...extra,
      },
    };
  };

  let crewThreadId: string | undefined;
  let prNumber: number | undefined;
  let prUrl: string | undefined;
  let headSha: string | undefined;
  let commits: readonly { readonly sha: string; readonly subject: string }[] | undefined;
  let crewOut: CommissionCrewOutput | undefined;
  let pendingFeedback: string | undefined;

  for (let round = 1; ; round++) {
    yield {
      op: "record-state",
      name: `state-crew-${round}`,
      state: {
        station,
        phase: "crew",
        detail: round === 1 ? "Crew building commissioning tooling and verify skill" : `Crew applying requested changes (round ${round})`,
        worktreePath: worktree.worktreePath,
        branch: worktree.branch,
        baseBranch: worktree.baseBranch,
        repository: worktree.repository,
        crewThreadId,
        prNumber,
        prUrl,
        checklist,
      },
    };

    let turn: ThreadTurnResult<CommissionCrewOutput>;
    if (!crewThreadId) {
      turn = (yield {
        op: "start-thread",
        name: `crew-commission-${round}`,
        role: "crew",
        title: `Station Upkeep: Commission ${station}`,
        projectPath: worktree.worktreePath,
        prompt: crewInitialPrompt(station, worktree, failing, homeRoot),
        schema: COMMISSION_SCHEMA as unknown as Record<string, unknown>,
      }) as ThreadTurnResult<CommissionCrewOutput>;
      crewThreadId = turn.threadId;
    } else {
      turn = (yield {
        op: "send-thread",
        name: `crew-commission-${round}`,
        threadId: crewThreadId,
        prompt: crewFeedbackPrompt(pendingFeedback ?? "Please address the commissioning issues and update your commits.", worktree.worktreePath),
        schema: COMMISSION_SCHEMA as unknown as Record<string, unknown>,
      }) as ThreadTurnResult<CommissionCrewOutput>;
    }
    pendingFeedback = undefined;
    if (turn.output) {
      crewOut = turn.output;
    }

    let pushReady = false;
    for (let pushAttempt = 1; !pushReady; pushAttempt++) {
      yield {
        op: "record-state",
        name: `state-pushing-${round}-${pushAttempt}`,
        state: {
          station,
          phase: "pushing",
          detail: prNumber ? `Pushing updates to PR #${prNumber}` : "Pushing upkeep branch and opening pull request",
          worktreePath: worktree.worktreePath,
          branch: worktree.branch,
          baseBranch: worktree.baseBranch,
          repository: worktree.repository,
          crewThreadId,
          prNumber,
          prUrl,
          summary: crewOut?.summary,
          catalog: crewOut?.catalog,
          requiredChecks: crewOut?.requiredChecks,
          reportMarkdown: crewOut?.reportMarkdown,
          checklist,
        },
      };

      const body = crewOut?.reportMarkdown?.trim() || turn.text?.trim() || `Station Upkeep commissioning tooling for ${station}.`;
      const pushRes = (yield {
        op: "push-pr",
        name: `push-pr-${round}-${pushAttempt}`,
        station,
        worktreePath: worktree.worktreePath,
        branch: worktree.branch,
        baseBranch: worktree.baseBranch,
        prNumber,
        body,
      }) as PushPrResult;

      if (pushRes.ok && pushRes.prNumber && pushRes.prUrl && pushRes.headSha) {
        prNumber = pushRes.prNumber;
        prUrl = pushRes.prUrl;
        headSha = pushRes.headSha;
        commits = pushRes.commits;
        pushReady = true;
        break;
      }

      const pushErr = pushRes.error ?? "push or PR creation failed";
      yield {
        op: "record-state",
        name: `state-push-hold-${round}-${pushAttempt}`,
        state: {
          station,
          phase: "hold",
          detail: `Push failed: ${pushErr}`,
          error: pushErr,
          worktreePath: worktree.worktreePath,
          branch: worktree.branch,
          baseBranch: worktree.baseBranch,
          repository: worktree.repository,
          crewThreadId,
          prNumber,
          prUrl,
          summary: crewOut?.summary,
          catalog: crewOut?.catalog,
          requiredChecks: crewOut?.requiredChecks,
          reportMarkdown: crewOut?.reportMarkdown,
          checklist,
        },
      };

      const pushAnswer = (yield {
        op: "ask",
        name: `commission-push-hold-${round}-${pushAttempt}`,
        kind: "commission",
        title: `Push failed for ${station} commissioning: ${pushErr}`,
        choices: [
          "Retry push",
          { value: "Send Crew to fix", requireReason: true },
          { value: "Abort", requireReason: true },
        ],
      }) as AskAnswer;

      if (!pushAnswer || pushAnswer.choice === "Abort") {
        const reason = pushAnswer?.reason ?? "aborted after push failure";
        yield* cleanup("aborted", reason, { crewThreadId, prNumber, prUrl, error: pushErr });
        return { outcome: "aborted", station, detail: reason, prUrl };
      }
      if (pushAnswer.choice === "Send Crew to fix") {
        pendingFeedback = `Push failed with: ${pushErr}\nFlight Director note: ${pushAnswer.reason ?? "Fix the push failure."}`;
        break;
      }
    }

    if (pendingFeedback) {
      continue;
    }

    let holdError: string | undefined;
    for (let holdAttempt = 1; ; holdAttempt++) {
      yield {
        op: "record-state",
        name: `state-hold-${round}-${holdAttempt}`,
        state: {
          station,
          phase: "hold",
          detail: holdError ? `Needs attention: ${holdError}` : `PR #${prNumber} ready for review and commissioning`,
          error: holdError,
          worktreePath: worktree.worktreePath,
          branch: worktree.branch,
          baseBranch: worktree.baseBranch,
          repository: worktree.repository,
          crewThreadId,
          prNumber,
          prUrl,
          headSha,
          commits,
          summary: crewOut?.summary,
          catalog: crewOut?.catalog,
          requiredChecks: crewOut?.requiredChecks,
          reportMarkdown: crewOut?.reportMarkdown,
          checklist,
        },
      };

      const answer = (yield {
        op: "ask",
        name: `commission-hold-${round}-${holdAttempt}`,
        kind: "commission",
        title: holdError ? `Retry commissioning ${station} (PR #${prNumber}): ${holdError}` : `Commission ${station} (PR #${prNumber})?`,
        links: prUrl ? [{ label: `PR #${prNumber}`, url: prUrl }] : undefined,
        choices: [
          "Approve & Commission",
          { value: "Request changes", requireReason: true },
          { value: "Abort", requireReason: true },
        ],
      }) as AskAnswer;

      if (!answer || answer.choice === "Abort") {
        const reason = answer?.reason ?? "aborted at commissioning hold";
        yield* cleanup("aborted", reason, { crewThreadId, prNumber, prUrl });
        return { outcome: "aborted", station, detail: reason, prUrl };
      }

      if (answer.choice === "Request changes") {
        pendingFeedback = answer.reason ?? "Please address the Flight Director's review feedback.";
        break;
      }

      if (!crewOut) {
        holdError = "Crew returned no structured Catalog update; choose Request changes to ask Crew for the JSON block.";
        continue;
      }

      yield {
        op: "record-state",
        name: `state-finishing-${round}-${holdAttempt}`,
        state: {
          station,
          phase: "finishing",
          detail: `Merging PR #${prNumber}, updating Catalog, enabling branch protection, and verifying checks`,
          worktreePath: worktree.worktreePath,
          branch: worktree.branch,
          baseBranch: worktree.baseBranch,
          repository: worktree.repository,
          crewThreadId,
          prNumber,
          prUrl,
          headSha,
          commits,
          summary: crewOut.summary,
          catalog: crewOut.catalog,
          requiredChecks: crewOut.requiredChecks,
          reportMarkdown: crewOut.reportMarkdown,
          checklist,
        },
      };

      const fin = (yield {
        op: "finish-commissioning",
        name: `finish-commissioning-${round}-${holdAttempt}`,
        station,
        clonePath: worktree.clonePath,
        baseBranch: worktree.baseBranch,
        repository: worktree.repository,
        prNumber: prNumber!,
        headSha: headSha!,
        catalog: crewOut.catalog,
        requiredChecks: crewOut.requiredChecks,
      }) as FinishResult;

      if (fin.ok) {
        yield* cleanup("commissioned", `Commissioned on ${fin.on ?? "today"} via PR #${prNumber}`, {
          crewThreadId,
          prNumber,
          prUrl,
          headSha,
          commits,
          summary: crewOut.summary,
          catalog: crewOut.catalog,
          requiredChecks: crewOut.requiredChecks,
          checklist: fin.checklist ?? checklist,
        });
        return { outcome: "commissioned", station, detail: `commissioned on ${fin.on ?? "today"}`, prUrl };
      }

      holdError = fin.error ?? "commissioning checks did not pass yet";
    }
  }
}
