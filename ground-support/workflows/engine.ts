import type { PinnedStation, Profile } from "../runner/catalog.ts";
import type { Dock } from "../runner/dock.ts";
import { finalGate } from "../runner/gate.ts";
import { decideHold, type HoldPolicy } from "../runner/policy.ts";
import type { MissionStatus } from "../runner/status.ts";
import { COMMIT_SCHEMA, PLAN_SCHEMA, REPRODUCE_SCHEMA, VERDICT_SCHEMA } from "./schemas.ts";

export type MissionPayload = {
  readonly missionId: string;
  readonly station: string;
  readonly briefPath: string;
  readonly profile?: string | undefined;
  readonly preLaunch?: HoldPolicy | undefined;
  readonly land?: HoldPolicy | undefined;
  readonly capcomThreadId?: string | undefined;
  readonly allowedFiles?: readonly string[] | undefined;
};

export type PlanOutput = {
  readonly allowedFiles: readonly string[];
  readonly stages?: number | null | undefined;
  readonly summary: string;
  readonly questions?: readonly string[] | null | undefined;
};

export type ReproduceOutput = {
  readonly check: string;
  readonly file: string;
  readonly name: string;
  readonly summary: string;
};

export type CommitOutput = { readonly summary: string };

export type ReviewVerdict = {
  readonly sha: string;
  readonly verdict: "approve" | "request-changes";
  readonly blocking: readonly { readonly summary: string; readonly file?: string | null | undefined }[];
  readonly nonBlocking: readonly { readonly summary: string; readonly file?: string | null | undefined }[];
};

export type DockedInfo = {
  readonly dock: Dock;
  readonly profile: Profile;
  readonly station: PinnedStation;
  readonly kickoff: readonly string[];
};

export type McResult = { readonly exitCode: number; readonly stdout: string };

export type ThreadTurnResult<T = unknown> = {
  readonly threadId: string;
  readonly output?: T | undefined;
  readonly text: string;
};

export type AskChoice = string | { readonly value: string; readonly requireReason?: boolean };

export type AskAnswer = { readonly choice: string; readonly reason?: string | undefined } | undefined;

export type WorkflowOp =
  | { readonly op: "title"; readonly text: string }
  | { readonly op: "dock"; readonly name: string; readonly payload: MissionPayload }
  | { readonly op: "mc"; readonly name: string; readonly argv: readonly string[] }
  | { readonly op: "status"; readonly name: string; readonly missionId: string }
  | { readonly op: "add-project"; readonly name: string; readonly dockPath: string; readonly title: string }
  | { readonly op: "remove-project"; readonly name: string; readonly dockPath: string }
  | { readonly op: "start-thread"; readonly name: string; readonly role: string; readonly projectPath: string; readonly title: string; readonly prompt: string; readonly schema?: Record<string, unknown> }
  | { readonly op: "send-thread"; readonly name: string; readonly threadId: string; readonly prompt: string; readonly schema?: Record<string, unknown> }
  | { readonly op: "write-verdict"; readonly name: string; readonly missionId: string; readonly round: number; readonly verdict: ReviewVerdict }
  | { readonly op: "write-report"; readonly name: string; readonly missionId: string; readonly dockPath: string; readonly outcome: string; readonly detail: string }
  | { readonly op: "ask"; readonly name: string; readonly kind: string; readonly title: string; readonly links?: readonly { readonly label: string; readonly url: string }[]; readonly choices: readonly AskChoice[] };

export type MissionOutcome = {
  readonly missionId: string;
  readonly outcome: "landed" | "sim-passed" | "aborted" | "safe-mode";
  readonly detail: string;
  readonly pullRequest?: number | undefined;
  readonly head?: string | undefined;
};

export function buildDockArgs(payload: MissionPayload, runId?: string): string[] {
  const args = ["dock", payload.station, payload.missionId, "--brief", payload.briefPath];
  if (payload.profile) args.push("--profile", payload.profile);
  if (payload.preLaunch) args.push("--pre-launch", payload.preLaunch);
  if (payload.land) args.push("--land", payload.land);
  if (runId) args.push("--workflow", runId);
  if (payload.capcomThreadId) args.push("--capcom-thread", payload.capcomThreadId);
  return args;
}

export function buildReviewRequest(input: {
  readonly missionControl: string;
  readonly missionId: string;
  readonly sha: string;
  readonly dockPath: string;
  readonly baseSha: string;
  readonly allowedFiles: readonly string[];
  readonly evidencePath: string;
}): string {
  return [
    `Read ${input.missionControl}/modules/roles/reviewer.md before anything else.`,
    `Mission:        ${input.missionId}`,
    `SHA:            ${input.sha} (return this exact 40-character SHA in your JSON verdict)`,
    `Brief:          ${input.dockPath}/.mission/brief.md`,
    `Allowed files:  ${input.allowedFiles.join(", ")}`,
    `Diff:           git -C ${input.dockPath} diff ${input.baseSha} ${input.sha}`,
    `Fix evidence:   ${input.evidencePath}`,
  ].join("\n");
}

function isGateStage(stage: MissionStatus["stage"]): stage is "reproduce" | "stage" | "fix" | "verify" {
  return stage === "reproduce" || stage === "stage" || stage === "fix" || stage === "verify";
}

function gatePrompt(stage: "reproduce" | "stage" | "fix" | "verify", detail: string, feedback?: string, caseChecks: readonly string[] = []): string {
  const prefix = feedback ? `Previous gate feedback:\n${feedback}\n\n` : "";
  if (stage === "reproduce") {
    const checksNote = caseChecks.length > 0 ? ` Use one of these exact check names for "check": ${caseChecks.join(", ")}.` : "";
    return `${prefix}Commit the failing reproduction/predicate test on the Scope Lock base inside the allowed files, then stop and return its exact check, file and test name as JSON.${checksNote}`;
  }
  if (stage === "stage") {
    return `${prefix}${detail}. Implement and commit the next Flight Plan Stage inside the allowed files, then stop and summarize the commit.`;
  }
  if (stage === "verify") {
    return `${prefix}Implement and commit the change inside the allowed files, then stop and summarize the commit.`;
  }
  return `${prefix}Implement and commit the fix on top of the accepted work inside the allowed files, then stop and summarize the commit.`;
}

function formatBlocking(verdict: ReviewVerdict): string {
  return verdict.blocking.map((b) => `- ${b.summary}${b.file ? ` (${b.file})` : ""}`).join("\n");
}

function prLinks(repository: string, pullRequest?: number): readonly { readonly label: string; readonly url: string }[] | undefined {
  if (pullRequest === undefined || !repository) return undefined;
  return [{ label: `PR #${pullRequest}`, url: `https://github.com/${repository}/pull/${pullRequest}` }];
}

export function* missionProgram(
  payload: MissionPayload,
  missionControl: string,
  flightRecordsRoot = `${missionControl}/../flight-records`,
): Generator<WorkflowOp, MissionOutcome, unknown> {
  const { missionId } = payload;
  yield { op: "title", text: `Mission ${missionId} (${payload.station})` };

  const docked = (yield { op: "dock", name: "dock", payload }) as DockedInfo;
  const { dock, profile, station, kickoff } = docked;
  const packetPath = `${dock.path}/.mission/pre-launch-packet.md`;
  const closingGate = finalGate(profile.gates);
  const caseChecks = station.checks.filter((check) => check.cases !== undefined).map((check) => check.name);

  const abortMission = function* (outcome: "aborted" | "safe-mode", detail: string): Generator<WorkflowOp, MissionOutcome, unknown> {
    yield { op: "write-report", name: `report-${outcome}`, missionId, dockPath: dock.path, outcome, detail };
    yield { op: "remove-project", name: `remove-project-${outcome}`, dockPath: dock.path };
    yield { op: "mc", name: `recover-${outcome}`, argv: ["recover", missionId, "discard"] };
    return { missionId, outcome, detail };
  };

  yield { op: "add-project", name: "register-dock", dockPath: dock.path, title: `Mission: ${missionId}` };

  const kickoffText = kickoff.join("\n");
  const planPrompt = profile.plan
    ? `${kickoffText}\n\nExplore the Dock read-only, write ${packetPath}, and return the planned allowedFiles${profile.gates.includes("stage") ? ", stages count" : ""}, summary, and any blocking questions as JSON.`
    : `${kickoffText}\n\nInspect the Dock read-only and return the smallest allowedFiles list needed for this quick fix and a short summary as JSON.`;

  let crewThreadId: string;
  let allowedFiles: readonly string[];
  let plannedStages: number | undefined;
  let questions: readonly string[] = [];

  if (!profile.plan && payload.allowedFiles && payload.allowedFiles.length > 0) {
    allowedFiles = payload.allowedFiles;
    const started = (yield {
      op: "start-thread",
      name: "crew-start",
      role: "crew",
      projectPath: dock.path,
      title: `Crew: ${missionId}`,
      prompt: `${kickoffText}\n\nScope Lock will cover: ${allowedFiles.join(", ")}. Confirm you read the Brief and are ready to implement.`,
      schema: COMMIT_SCHEMA,
    }) as ThreadTurnResult<CommitOutput>;
    crewThreadId = started.threadId;
  } else {
    const planned = (yield {
      op: "start-thread",
      name: "crew-plan",
      role: "crew",
      projectPath: dock.path,
      title: `Crew: ${missionId}`,
      prompt: planPrompt,
      schema: PLAN_SCHEMA,
    }) as ThreadTurnResult<PlanOutput>;
    crewThreadId = planned.threadId;
    allowedFiles = planned.output?.allowedFiles?.length ? planned.output.allowedFiles : payload.allowedFiles ?? ["**"];
    plannedStages = typeof planned.output?.stages === "number" && planned.output.stages >= 1 ? planned.output.stages : undefined;
    questions = planned.output?.questions ?? [];
  }

  yield { op: "mc", name: "attach-crew", argv: ["attach", missionId, "--role", "crew", "--thread", crewThreadId] };

  const preLaunchDecision = decideHold(profile.holds.preLaunch, {
    changedPaths: allowedFiles,
    changedLines: 0,
    hasBinary: false,
    protectedPaths: station.protectedPaths,
    limits: profile.holds.lowRisk,
    cleanChecks: questions.length === 0,
    cleanReview: true,
  });

  if (preLaunchDecision.hold) {
    const why = questions.length > 0 ? `Questions: ${questions.join("; ")}` : preLaunchDecision.reasons.join("; ");
    const answer = (yield {
      op: "ask",
      name: "pre-launch",
      kind: "pre-launch",
      title: `Approve pre-launch scope for ${missionId} (${allowedFiles.join(", ")})? ${why}`,
      choices: ["Approve", { value: "Reject", requireReason: true }],
    }) as AskAnswer;
    if (!answer || answer.choice !== "Approve") {
      return yield* abortMission("aborted", answer?.reason ? `pre-launch rejected: ${answer.reason}` : "pre-launch rejected");
    }
  }

  const approveArgs = ["approve", missionId, ...allowedFiles.flatMap((file) => ["--allow", file])];
  if (profile.gates.includes("stage")) {
    approveArgs.push("--stages", String(plannedStages ?? 1));
  }
  const approved = (yield { op: "mc", name: "approve", argv: approveArgs }) as McResult;
  if (approved.exitCode !== 0) {
    return yield* abortMission("aborted", `approve failed: ${approved.stdout.trim()}`);
  }

  let turn = 0;
  let pushRound = 0;
  let reviewRound = 0;
  let landRound = 0;
  let feedback: string | undefined;
  let reworkRequired = false;

  while (true) {
    while (true) {
      turn += 1;
      const status = (yield { op: "status", name: `status-gate-${turn}`, missionId }) as MissionStatus;
      const gate = isGateStage(status.stage) ? status.stage : reworkRequired ? closingGate : undefined;
      if (!gate) {
        break;
      }
      if (gate === "reproduce") {
        const reply = (yield {
          op: "send-thread",
          name: `crew-reproduce-${turn}`,
          threadId: crewThreadId,
          prompt: gatePrompt(gate, status.detail, feedback, caseChecks),
          schema: REPRODUCE_SCHEMA,
        }) as ThreadTurnResult<ReproduceOutput>;
        feedback = undefined;
        const target = reply.output;
        if (!target) {
          feedback = "You must return check, file, and name as JSON for the Reproduce gate.";
          continue;
        }
        const res = (yield {
          op: "mc",
          name: `submit-reproduce-${turn}`,
          argv: ["submit", missionId, "--check", target.check, "--file", target.file, "--name", target.name],
        }) as McResult;
        if (res.exitCode === 0) continue;
        if (res.exitCode === 4 || res.exitCode === 5) {
          const holdKind = res.exitCode === 5 ? "safe-mode" : "hold";
          const ans = (yield {
            op: "ask",
            name: `gate-${holdKind}-${turn}`,
            kind: holdKind,
            title: `${missionId} entered ${holdKind}: ${res.stdout.trim().split(/\r?\n/).at(-1) ?? holdKind}`,
            choices: ["Retry", "Abort"],
          }) as AskAnswer;
          if (!ans || ans.choice !== "Retry") {
            return yield* abortMission(res.exitCode === 5 ? "safe-mode" : "aborted", res.stdout.trim());
          }
        }
        feedback = res.exitCode === 3 ? `Infrastructure error (not charged to retry budget):\n${res.stdout.trim()}` : res.stdout.trim();
      } else {
        yield {
          op: "send-thread",
          name: `crew-${gate}-${turn}`,
          threadId: crewThreadId,
          prompt: gatePrompt(gate, status.detail, feedback, caseChecks),
          schema: COMMIT_SCHEMA,
        };
        feedback = undefined;
        const res = (yield { op: "mc", name: `submit-${gate}-${turn}`, argv: ["submit", missionId] }) as McResult;
        if (res.exitCode === 0) {
          reworkRequired = false;
          continue;
        }
        if (res.exitCode === 4 || res.exitCode === 5) {
          const holdKind = res.exitCode === 5 ? "safe-mode" : "hold";
          const ans = (yield {
            op: "ask",
            name: `gate-${holdKind}-${turn}`,
            kind: holdKind,
            title: `${missionId} entered ${holdKind}: ${res.stdout.trim().split(/\r?\n/).at(-1) ?? holdKind}`,
            choices: ["Retry", "Abort"],
          }) as AskAnswer;
          if (!ans || ans.choice !== "Retry") {
            return yield* abortMission(res.exitCode === 5 ? "safe-mode" : "aborted", res.stdout.trim());
          }
        }
        feedback = res.exitCode === 3 ? `Infrastructure error (not charged to retry budget):\n${res.stdout.trim()}` : res.stdout.trim();
      }
    }

    const postGate = (yield { op: "status", name: `status-post-gate-${turn}`, missionId }) as MissionStatus;
    if (station.sim) {
      yield { op: "write-report", name: "report-sim", missionId, dockPath: dock.path, outcome: "met", detail: `Sim passed at ${postGate.head ?? ""}` };
      yield { op: "remove-project", name: "remove-project-sim", dockPath: dock.path };
      yield { op: "mc", name: "recover-sim", argv: ["recover", missionId, "discard"] };
      return { missionId, outcome: "sim-passed", detail: "Sim passed", head: postGate.head };
    }

    while (true) {
      pushRound += 1;
      const pushed = (yield { op: "mc", name: `push-${pushRound}`, argv: ["push", missionId] }) as McResult;
      if (pushed.exitCode === 0) break;
      const ans = (yield {
        op: "ask",
        name: `push-hold-${pushRound}`,
        kind: "hold",
        title: `Push failed for ${missionId}: ${pushed.stdout.trim().split(/\r?\n/).at(-1) ?? "push failed"}`,
        choices: ["Retry", "Abort"],
      }) as AskAnswer;
      if (!ans || ans.choice !== "Retry") {
        return yield* abortMission("aborted", `push failed: ${pushed.stdout.trim()}`);
      }
    }

    if (profile.review !== "none") {
      let recycleToCrew = false;
      while (true) {
        reviewRound += 1;
        const head = postGate.head ?? "";
        const reviewPrompt = buildReviewRequest({
          missionControl,
          missionId,
          sha: head,
          dockPath: dock.path,
          baseSha: dock.baseSha,
          allowedFiles,
          evidencePath: `${flightRecordsRoot}/${missionId}/evidence`,
        });
        const reviewed = (yield {
          op: "start-thread",
          name: `reviewer-${reviewRound}`,
          role: "reviewer",
          projectPath: missionControl,
          title: `Review ${missionId} (round ${reviewRound})`,
          prompt: reviewPrompt,
          schema: VERDICT_SCHEMA,
        }) as ThreadTurnResult<ReviewVerdict>;
        const verdict: ReviewVerdict = reviewed.output ?? {
          sha: head,
          verdict: "request-changes",
          blocking: [{ summary: "Reviewer returned no structured verdict" }],
          nonBlocking: [],
        };
        const verdictPath = (yield { op: "write-verdict", name: `save-verdict-${reviewRound}`, missionId, round: reviewRound, verdict }) as string;
        const recorded = (yield {
          op: "mc",
          name: `record-review-${reviewRound}`,
          argv: ["review", missionId, "--verdict", verdictPath, "--thread", reviewed.threadId],
        }) as McResult;
        if (recorded.exitCode === 0) {
          break;
        }
        const reviewError = recorded.stdout.trim().startsWith("error:") || (recorded.exitCode !== 1 && recorded.exitCode !== 4);
        if (reviewError) {
          const ans = (yield {
            op: "ask",
            name: `review-error-${reviewRound}`,
            kind: "hold",
            title: `Review round ${reviewRound} for ${missionId} could not be recorded: ${recorded.stdout.trim()}`,
            choices: ["Retry Review", "Abort"],
          }) as AskAnswer;
          if (!ans || ans.choice !== "Retry Review") {
            return yield* abortMission("aborted", `review error: ${recorded.stdout.trim()}`);
          }
          continue;
        }
        if (recorded.exitCode === 1) {
          feedback = `Independent Review requested changes:\n${formatBlocking(verdict)}`;
          reworkRequired = true;
          recycleToCrew = true;
          break;
        }
        const preReviewHold = (yield { op: "status", name: `status-review-hold-${reviewRound}`, missionId }) as MissionStatus;
        const links = prLinks(station.repository, preReviewHold.pullRequest);
        const ans = (yield {
          op: "ask",
          name: `review-hold-${reviewRound}`,
          kind: "hold",
          title: `Review round ${reviewRound} for ${missionId} still requests changes:\n${formatBlocking(verdict)}`,
          ...(links ? { links } : {}),
          choices: [{ value: "Request changes", requireReason: true }, "Abort"],
        }) as AskAnswer;
        if (!ans || ans.choice === "Abort") {
          return yield* abortMission("aborted", "aborted at review disagreement");
        }
        feedback = `Flight Director requested changes: ${ans.reason ?? formatBlocking(verdict)}`;
        reworkRequired = true;
        recycleToCrew = true;
        break;
      }
      if (recycleToCrew) {
        continue;
      }
    }

    landRound += 1;
    const preLand = (yield { op: "status", name: `status-land-${landRound}`, missionId }) as MissionStatus;
    const links = prLinks(station.repository, preLand.pullRequest);
    let landed = false;
    let holdNote = "";
    let recycleFromLand = false;
    if (profile.holds.land !== "always") {
      const auto = (yield { op: "mc", name: `land-auto-${landRound}`, argv: ["land", missionId, "--auto"] }) as McResult;
      if (auto.exitCode === 0) {
        landed = true;
      } else {
        holdNote = auto.stdout.trim();
      }
    }
    let landAttempt = 0;
    while (!landed) {
      landAttempt += 1;
      const suffix = landAttempt === 1 ? `${landRound}` : `${landRound}-${landAttempt}`;
      const title = holdNote
        ? `Go to land ${missionId} (PR #${preLand.pullRequest ?? "?"})? ${holdNote}`
        : `Go to land ${missionId} (PR #${preLand.pullRequest ?? "?"})?`;
      const ans = (yield {
        op: "ask",
        name: `land-hold-${suffix}`,
        kind: "land",
        title,
        ...(links ? { links } : {}),
        choices: ["Go", { value: "Request changes", requireReason: true }, "Abort"],
      }) as AskAnswer;
      if (!ans || ans.choice === "Abort") {
        return yield* abortMission("aborted", "aborted at Land hold");
      }
      if (ans.choice === "Request changes") {
        feedback = `Flight Director requested changes: ${ans.reason ?? "see review"}`;
        reworkRequired = true;
        recycleFromLand = true;
        break;
      }
      const go = (yield { op: "mc", name: `land-go-${suffix}`, argv: ["land", missionId, "--go"] }) as McResult;
      if (go.exitCode === 0) {
        landed = true;
      } else {
        holdNote = go.stdout.trim();
      }
    }
    if (recycleFromLand) {
      continue;
    }

    yield { op: "write-report", name: "report-landed", missionId, dockPath: dock.path, outcome: "met", detail: `Landed PR #${preLand.pullRequest ?? "?"}` };
    yield { op: "remove-project", name: "remove-project-landed", dockPath: dock.path };
    yield { op: "mc", name: "recover-landed", argv: ["recover", missionId, "landed"] };
    return { missionId, outcome: "landed", detail: `Landed PR #${preLand.pullRequest ?? "?"}`, pullRequest: preLand.pullRequest, head: preLand.head };
  }
}
