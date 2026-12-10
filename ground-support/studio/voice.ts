import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Context, collectStatuses } from "../runner/cli.ts";
import { ItemError } from "./items.ts";
import { launchCommissioning, launchMission, type Launcher } from "./launch.ts";
import { commissioningStates, missionDetail, stationCatalog } from "./skyport.ts";
import { answerWorkflowHold, listWorkflowQuestions } from "./workflows.ts";

export const DEFAULT_VOICE_MODEL = "models/gemini-4-live";
export const VOICE_NAMES = ["Charon", "Fenrir", "Kore", "Aoede", "Puck"] as const;
export type VoiceName = (typeof VOICE_NAMES)[number];

const AUTH_TOKENS_URL = "https://generativelanguage.googleapis.com/v1alpha/auth_tokens";
const LIVE_WS_BASE = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained";
const MAX_TEXT_CHARS = 3000;

type Env = Readonly<Record<string, string>>;
type FetchLike = typeof fetch;

export type VoiceSessionConfig = {
  readonly wsUrl: string;
  readonly model: string;
  readonly voice: VoiceName;
  readonly voices: readonly VoiceName[];
  readonly systemInstruction: string;
  readonly tools: readonly Record<string, unknown>[];
};

const envVal = (env: Env, key: string): string | undefined => {
  const found = Object.keys(env).find((k) => k.toUpperCase() === key);
  const val = found ? env[found]?.trim() : "";
  return val ? val : undefined;
};

export function readGeminiApiKey(env: Env, home: string = homedir()): string | undefined {
  const fromEnv = envVal(env, "GEMINI_API_KEY") ?? envVal(env, "GOOGLE_API_KEY");
  if (fromEnv) return fromEnv;
  const keyFile = join(home, ".mission-control", "gemini.key");
  if (!existsSync(keyFile)) return undefined;
  const raw = readFileSync(keyFile, "utf8").trim();
  return raw || undefined;
}

export function voiceStatus(env: Env, home: string = homedir()): { readonly configured: boolean; readonly model: string; readonly voices: readonly VoiceName[] } {
  return {
    configured: readGeminiApiKey(env, home) !== undefined,
    model: envVal(env, "MC_VOICE_MODEL") ?? DEFAULT_VOICE_MODEL,
    voices: VOICE_NAMES,
  };
}

export const VOICE_TOOL_DECLARATIONS = [
  {
    name: "get_fleet_status",
    description: "Read the live Mission Control fleet: active and recent missions, pending Holds awaiting Flight Director input, active Station commissioning runs, and all Stations.",
    parameters: { type: "OBJECT", properties: {} },
  },
  {
    name: "get_mission_detail",
    description: "Read detailed status, recorded documents (Brief, Pre-launch Packet, Review Verdict, Mission Report), commits, changed files, and gate attempts for one mission.",
    parameters: {
      type: "OBJECT",
      properties: {
        missionId: { type: "STRING", description: "Mission ID, such as active-section-unscrolled-top." },
      },
      required: ["missionId"],
    },
  },
  {
    name: "get_station_detail",
    description: "Read a Station's Catalog entry, checks, commissioning status, and any active commissioning PR or Crew summary.",
    parameters: {
      type: "OBJECT",
      properties: {
        station: { type: "STRING", description: "Station name, such as caleb-mills-dev or uvs-decks-gg." },
      },
      required: ["station"],
    },
  },
  {
    name: "focus_ui",
    description: "Open or switch the Skyport Studio card on screen so the Flight Director can see the exact mission, station, or panel you are discussing.",
    parameters: {
      type: "OBJECT",
      properties: {
        type: { type: "STRING", description: "One of: mission, station, home, capcom, close." },
        id: { type: "STRING", description: "Mission ID when type is mission, or Station name when type is station." },
        pane: { type: "STRING", description: "Optional Station pane: overview, commissioning, design, proposals." },
        tab: { type: "STRING", description: "Optional Mission tab: steps, log, kit, diff, doc:review-verdict, doc:pre-launch-packet, doc:brief." },
      },
      required: ["type"],
    },
  },
  {
    name: "launch_mission",
    description: "Launch a new Mission to a commissioned Station via CAPCOM. Never call with confirmed=true until you have read back the station, profile, and goal aloud and received explicit verbal confirmation from the Flight Director.",
    parameters: {
      type: "OBJECT",
      properties: {
        station: { type: "STRING", description: "Commissioned Station name." },
        request: { type: "STRING", description: "What should be true when the mission lands." },
        profile: { type: "STRING", description: "Optional Profile name (quick-fix, bug-fix, pathfinder)." },
        missionId: { type: "STRING", description: "Optional lowercase hyphenated mission ID." },
        preLaunch: { type: "STRING", description: "Optional pre-launch hold policy: always, auto-if-low-risk, never." },
        land: { type: "STRING", description: "Optional land hold policy: always, auto-if-low-risk, never." },
        confirmed: { type: "BOOLEAN", description: "Must be true only after explicit verbal confirmation from the Flight Director." },
      },
      required: ["station", "request", "confirmed"],
    },
  },
  {
    name: "start_commissioning",
    description: "Start the durable Commissioning workflow for an uncommissioned Station. Only call with confirmed=true after explicit verbal confirmation.",
    parameters: {
      type: "OBJECT",
      properties: {
        station: { type: "STRING", description: "Uncommissioned Station name." },
        confirmed: { type: "BOOLEAN", description: "Must be true only after explicit verbal confirmation from the Flight Director." },
      },
      required: ["station", "confirmed"],
    },
  },
  {
    name: "answer_hold",
    description: "Answer a pending workflow Hold (Pre-launch, Land, Review, Push, or Commissioning). Always read back the exact target, PR number if any, and chosen action first, and only set confirmed=true after explicit verbal confirmation.",
    parameters: {
      type: "OBJECT",
      properties: {
        runId: { type: "STRING", description: "Workflow run ID from get_fleet_status." },
        wait: { type: "STRING", description: "Wait name from get_fleet_status." },
        choice: { type: "STRING", description: "Exact choice string from the Hold's choices." },
        reason: { type: "STRING", description: "Required when the choice needs a reason (such as Reject, Request changes, or Abort)." },
        confirmed: { type: "BOOLEAN", description: "Must be true only after explicit verbal confirmation from the Flight Director." },
      },
      required: ["runId", "wait", "choice", "confirmed"],
    },
  },
] as const;

export function buildVoiceInstruction(root: string, uiContext?: string): string {
  const stations = stationCatalog(join(root, "stations"))
    .map((s) => `${s.name} (${s.sim ? "Sim Station" : s.commissioned ? "commissioned" : "not commissioned"})`)
    .join(", ");
  return [
    "You are CAPCOM on the live voice loop inside Mission Control's Skyport Studio.",
    "Speak with a calm, crisp, helpful Flight Control cadence — concise (1 to 3 short sentences per reply unless asked for deeper detail), natural, and direct.",
    "Use Mission Control's canonical terms: Flight Director, CAPCOM, Crew, Reviewer, Station, Dock, Hold, Safe Mode, Commissioning, Profile, Scope Lock.",
    `Known Stations right now: ${stations || "none"}.`,
    "Rules:",
    "- Never guess mission status, PR numbers, check outcomes, or Hold choices — call get_fleet_status, get_mission_detail, or get_station_detail first.",
    "- When discussing a specific mission or station, you can call focus_ui so it opens on the Flight Director's Skyport screen.",
    "- Safety rule (Non-Waivable): Before calling launch_mission, start_commissioning, or answer_hold with confirmed=true, ALWAYS read back the exact Station, Mission ID or PR number, and action aloud, and wait for the Flight Director's explicit verbal confirmation.",
    "- Never make Go/No-Go judgments on behalf of the Flight Director; relay facts cleanly.",
    ...(uiContext ? [`Current Skyport screen context: ${uiContext}`] : []),
  ].join("\n");
}

function pickVoice(requested: unknown, env: Env): VoiceName {
  const candidate = typeof requested === "string" && requested.trim() !== "" ? requested.trim() : envVal(env, "MC_VOICE_NAME") ?? "Charon";
  return (VOICE_NAMES as readonly string[]).includes(candidate) ? (candidate as VoiceName) : "Charon";
}

export async function createVoiceSession(
  root: string,
  env: Env,
  input: Record<string, unknown> = {},
  home: string = homedir(),
  fetcher: FetchLike = fetch,
): Promise<VoiceSessionConfig> {
  const apiKey = readGeminiApiKey(env, home);
  if (!apiKey) {
    throw new ItemError("GEMINI_API_KEY is not configured; set GEMINI_API_KEY or save your key to ~/.mission-control/gemini.key");
  }
  const model = envVal(env, "MC_VOICE_MODEL") ?? DEFAULT_VOICE_MODEL;
  const voice = pickVoice(input.voice, env);
  const uiContext = typeof input.uiContext === "string" && input.uiContext.trim() !== "" ? input.uiContext.trim().slice(0, 500) : undefined;
  const now = Date.now();
  const res = await fetcher(AUTH_TOKENS_URL, {
    method: "POST",
    headers: { "x-goog-api-key": apiKey, "content-type": "application/json" },
    body: JSON.stringify({
      uses: 1,
      expireTime: new Date(now + 25 * 60_000).toISOString(),
      newSessionExpireTime: new Date(now + 2 * 60_000).toISOString(),
    }),
  });
  if (!res.ok) {
    const errText = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`Gemini auth_tokens failed (HTTP ${res.status}): ${errText || res.statusText}`);
  }
  const body = (await res.json()) as { name?: string };
  if (typeof body.name !== "string" || body.name === "") {
    throw new Error("Gemini auth_tokens returned no token name");
  }
  return {
    wsUrl: `${LIVE_WS_BASE}?access_token=${encodeURIComponent(body.name)}`,
    model,
    voice,
    voices: VOICE_NAMES,
    systemInstruction: buildVoiceInstruction(root, uiContext),
    tools: [{ functionDeclarations: VOICE_TOOL_DECLARATIONS }],
  };
}

const trimText = (text: string, cap = MAX_TEXT_CHARS): string => (text.length > cap ? `${text.slice(0, cap)}\n…(truncated)` : text);

export async function executeVoiceTool(
  context: Context,
  launcher: Launcher,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  switch (name) {
    case "get_fleet_status": {
      const [statuses, questions] = await Promise.all([
        Promise.resolve(collectStatuses(context)),
        listWorkflowQuestions(launcher.root, launcher.env),
      ]);
      const stations = stationCatalog(context.catalogDir).map((s) => ({
        name: s.name,
        commissioned: s.commissioned,
        sim: s.sim,
        checksCount: s.checks.length,
        description: s.description,
      }));
      const commissioning = commissioningStates(context.flightRecordsRoot).map((c) => ({
        station: c.station,
        phase: c.phase,
        detail: c.detail,
        runId: c.runId,
        prNumber: c.prNumber,
        prUrl: c.prUrl,
        error: c.error,
      }));
      const activeMissions = statuses
        .filter((s) => s.stage !== "recovered")
        .map((s) => ({
          missionId: s.missionId,
          station: s.station,
          profile: s.profile,
          stage: s.stage,
          detail: s.detail,
          needsYou: s.needsYou,
          pullRequest: s.pullRequest,
          workflowRunId: s.workflowRunId,
        }));
      const recentRecovered = statuses
        .filter((s) => s.stage === "recovered")
        .slice(0, 5)
        .map((s) => ({ missionId: s.missionId, station: s.station, landed: s.landed, pullRequest: s.pullRequest }));
      const holds = questions.map((q) => ({
        runId: q.runId,
        wait: q.name,
        kind: q.request.kind ?? "hold",
        title: q.request.title,
        choices: q.request.choices,
        links: q.request.links ?? [],
        askedAt: q.askedAt,
      }));
      return { activeMissions, holds, commissioning, stations, recentRecovered };
    }

    case "get_mission_detail": {
      const missionId = String(args.missionId ?? "").trim();
      const detail = missionDetail(context, missionId);
      if (!detail) return { error: `No mission found with id "${missionId}"` };
      return {
        status: detail.status,
        progress: detail.progress ?? null,
        docs: detail.docs.map((d) => ({ id: d.id, title: d.title, content: trimText(d.content, 2000) })),
        attempts: detail.attempts.slice(-5),
        diff: detail.diff
          ? {
              repository: detail.diff.repository,
              commits: detail.diff.commits,
              files: detail.diff.files.map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions })),
            }
          : null,
        recentLog: detail.log.slice(-8),
      };
    }

    case "get_station_detail": {
      const nameArg = String(args.station ?? "").trim();
      const station = stationCatalog(context.catalogDir).find((s) => s.name === nameArg);
      if (!station) return { error: `No Station named "${nameArg}" in the Catalog` };
      const comm = commissioningStates(context.flightRecordsRoot).find((c) => c.station === nameArg);
      return {
        station,
        commissioning: comm
          ? {
              ...comm,
              reportMarkdown: comm.reportMarkdown ? trimText(comm.reportMarkdown, 1800) : undefined,
            }
          : null,
      };
    }

    case "launch_mission": {
      if (args.confirmed !== true) {
        return {
          needsConfirmation: true,
          message: `Read back to the Flight Director before launching: station=${String(args.station ?? "")}, profile=${String(args.profile ?? "CAPCOM chooses")}, request="${String(args.request ?? "")}". Ask for explicit confirmation, then call launch_mission again with confirmed=true.`,
        };
      }
      const out = await launchMission(launcher, args);
      return { launched: true, ...out };
    }

    case "start_commissioning": {
      if (args.confirmed !== true) {
        return {
          needsConfirmation: true,
          message: `Read back to the Flight Director before starting commissioning for Station ${String(args.station ?? "")}. Ask for explicit confirmation, then call start_commissioning again with confirmed=true.`,
        };
      }
      const out = await launchCommissioning(launcher, { station: args.station });
      return { started: true, runId: out.runId, station: out.station };
    }

    case "answer_hold": {
      if (args.confirmed !== true) {
        return {
          needsConfirmation: true,
          message: `Read back to the Flight Director before answering Hold (runId=${String(args.runId ?? "")}, wait=${String(args.wait ?? "")}, choice="${String(args.choice ?? "")}"). Ask for explicit confirmation, then call answer_hold again with confirmed=true.`,
        };
      }
      const out = await answerWorkflowHold(launcher.root, launcher.env, args);
      return out;
    }

    default:
      throw new ItemError(`unknown voice tool: ${name}`);
  }
}
