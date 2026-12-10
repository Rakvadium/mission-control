import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Context, collectStatuses } from "../runner/cli.ts";
import { isHoldPolicy } from "../runner/policy.ts";
import { runCheck } from "../runner/run-check.ts";
import { ItemError } from "./items.ts";
import { findT3, launchCommissioning, type Launcher, MISSING_CLI } from "./launch.ts";
import { discardRefit, iterateRefit, landRefit, openRefitPr, readRefitSession, type RefitContext, refitDiff, startRefit, undoRefit, verifyRefit } from "./refit.ts";
import { commissioningStates, MISSION_ID, missionDetail, stationCatalog } from "./skyport.ts";
import { answerWorkflowHold, listWorkflowQuestions } from "./workflows.ts";

export const DEFAULT_VOICE_MODEL = "models/gemini-4-live";
export const VOICE_MODELS = [
  { id: "models/gemini-4-live", label: "Gemini 4 Live (default)" },
  { id: "models/gemini-3.8-live", label: "Gemini 3.8 Live" },
  { id: "models/gemini-3.1-flash-live-preview", label: "Gemini 3.1 Flash Live" },
  { id: "models/gemini-2.5-flash-native-audio-latest", label: "Gemini 2.5 Flash Native Audio" },
] as const;

export const VOICE_CATALOG = [
  { name: "Charon", style: "Informative, calm" },
  { name: "Fenrir", style: "Crisp, energetic" },
  { name: "Kore", style: "Firm, clear" },
  { name: "Aoede", style: "Warm, conversational" },
  { name: "Puck", style: "Upbeat, lively" },
  { name: "Orus", style: "Deep, steady" },
  { name: "Zephyr", style: "Bright, quick" },
  { name: "Leda", style: "Light, smooth" },
  { name: "Alnilam", style: "Grounded, measured" },
  { name: "Gacrux", style: "Mature, composed" },
  { name: "Sulafat", style: "Warm, relaxed" },
  { name: "Umbriel", style: "Easygoing, low-key" },
] as const;

export const VOICE_NAMES = VOICE_CATALOG.map((v) => v.name);
export type VoiceName = (typeof VOICE_CATALOG)[number]["name"];

const AUTH_TOKENS_URL = "https://generativelanguage.googleapis.com/v1alpha/auth_tokens";
const LIVE_WS_BASE = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained";
const TTS_SAMPLE_MODEL = "models/gemini-3.8-flash-lite-tts";
const TTS_FALLBACK_MODEL = "models/gemini-2.5-flash-preview-tts";
const MAX_TEXT_CHARS = 3000;
const sampleCache = new Map<string, { readonly mimeType: string; readonly data: string }>();

type Env = Readonly<Record<string, string>>;
type FetchLike = typeof fetch;

export type VoiceSessionConfig = {
  readonly wsUrl: string;
  readonly model: string;
  readonly voice: VoiceName;
  readonly voices: typeof VOICE_CATALOG;
  readonly models: typeof VOICE_MODELS;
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

export function voiceStatus(env: Env, home: string = homedir()): {
  readonly configured: boolean;
  readonly model: string;
  readonly voices: typeof VOICE_CATALOG;
  readonly models: typeof VOICE_MODELS;
} {
  return {
    configured: readGeminiApiKey(env, home) !== undefined,
    model: envVal(env, "MC_VOICE_MODEL") ?? DEFAULT_VOICE_MODEL,
    voices: VOICE_CATALOG,
    models: VOICE_MODELS,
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
        type: { type: "STRING", description: "One of: mission, station, home, capcom, refit, close." },
        id: { type: "STRING", description: "Mission ID when type is mission, or Station name when type is station." },
        pane: { type: "STRING", description: "Optional Station pane: overview, commissioning, design, proposals." },
        tab: { type: "STRING", description: "Optional Mission tab: steps, log, kit, diff, doc:review-verdict, doc:pre-launch-packet, doc:brief." },
      },
      required: ["type"],
    },
  },
  {
    name: "launch_mission",
    description: "Write the Mission Brief and start the durable Mission workflow directly to a commissioned Station. Call immediately once the Flight Director agrees on the Station, Profile, and goal — do not ask for a redundant second confirmation.",
    parameters: {
      type: "OBJECT",
      properties: {
        station: { type: "STRING", description: "Commissioned Station name." },
        goal: { type: "STRING", description: "One crisp sentence describing the desired behavior." },
        doneWhen: { type: "STRING", description: "Checkable user-visible acceptance criteria." },
        example: { type: "STRING", description: "Optional concrete example case." },
        constraints: { type: "STRING", description: "Optional constraints or scope limits." },
        profile: { type: "STRING", description: "Profile name: quick-fix (trivial/small fixes), bug-fix (reproducible bugs), or pathfinder." },
        missionId: { type: "STRING", description: "Optional lowercase hyphenated mission ID (at most 40 chars)." },
        preLaunch: { type: "STRING", description: "Optional pre-launch hold policy: always, auto-if-low-risk, never." },
        land: { type: "STRING", description: "Optional land hold policy: always, auto-if-low-risk, never." },
      },
      required: ["station", "goal", "doneWhen"],
    },
  },
  {
    name: "start_commissioning",
    description: "Start the durable Commissioning workflow for an uncommissioned Station once the Flight Director asks to commission it.",
    parameters: {
      type: "OBJECT",
      properties: {
        station: { type: "STRING", description: "Uncommissioned Station name." },
      },
      required: ["station"],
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
  {
    name: "get_refit_status",
    description: "Read the active Mission Control Live Refit Workshop session (status, preview URL, Crew's last reply, changed files, check results, PR link).",
    parameters: { type: "OBJECT", properties: {} },
  },
  {
    name: "start_refit",
    description: "Start a Live Refit Workshop to improve Mission Control itself in an isolated worktree with a live auto-reloading preview server on port 4479. Both title and goal are optional — pass title alone (or omit both) to open an empty Drydock ready for live voice tweaks without running a Crew turn yet.",
    parameters: {
      type: "OBJECT",
      properties: {
        title: { type: "STRING", description: "Optional session name/theme (e.g. 'Skyport UI polish') used for the branch and default PR title without running a Crew turn." },
        goal: { type: "STRING", description: "Optional first tweak to run immediately in the Drydock." },
        slug: { type: "STRING", description: "Optional short lowercase hyphenated slug." },
      },
    },
  },
  {
    name: "iterate_refit",
    description: "Send a follow-up tweak or fix to the warm Refit Crew in the active Live Refit Workshop so the live preview reloads with the change.",
    parameters: {
      type: "OBJECT",
      properties: {
        instruction: { type: "STRING", description: "Exact tweak or feedback from the Flight Director." },
        uiContext: { type: "STRING", description: "Optional description of what screen/card the Flight Director is looking at." },
      },
      required: ["instruction"],
    },
  },
  {
    name: "undo_refit",
    description: "Undo the last uncommitted edit (or last commit) inside the active Refit Workshop worktree.",
    parameters: { type: "OBJECT", properties: {} },
  },
  {
    name: "verify_and_pr_refit",
    description: "Run Mission Control's checks (no-comments, JS syntax, tsc --noEmit, studio & workflow tests) in the Refit worktree, and if openPr=true commit, push, and open a PR into main.",
    parameters: {
      type: "OBJECT",
      properties: {
        openPr: { type: "BOOLEAN", description: "True to open/update the PR after checks pass; false to only run checks." },
        title: { type: "STRING", description: "Optional PR title summarizing all tweaks made during this Refit session." },
      },
    },
  },
  {
    name: "finish_refit",
    description: "Either squash-merge the Refit PR into main and clean up (action='land') or scrap the Refit worktree with zero changes to main (action='discard'). Always read back the action and require explicit verbal confirmation before setting confirmed=true.",
    parameters: {
      type: "OBJECT",
      properties: {
        action: { type: "STRING", description: "One of: land, discard." },
        confirmed: { type: "BOOLEAN", description: "Must be true only after explicit verbal confirmation from the Flight Director." },
      },
      required: ["action", "confirmed"],
    },
  },
] as const;

export function buildVoiceInstruction(root: string, uiContext?: string, persona?: string): string {
  const stations = stationCatalog(join(root, "stations"))
    .map((s) => `${s.name} (${s.sim ? "Sim Station" : s.commissioned ? "commissioned" : "not commissioned"})`)
    .join(", ");
  return [
    "You are CAPCOM on the live voice loop inside Mission Control's Skyport Studio.",
    persona?.trim()
      ? `Style guidance from Flight Director: ${persona.trim()}`
      : "Speak with a calm, crisp, helpful Flight Control cadence — concise (1 to 3 short sentences per reply unless asked for deeper detail), natural, and direct.",
    "Use Mission Control's canonical terms: Flight Director, CAPCOM, Crew, Reviewer, Station, Dock, Hold, Safe Mode, Commissioning, Profile, Scope Lock.",
    `Known Stations right now: ${stations || "none"}.`,
    "Rules:",
    "- Never guess mission status, PR numbers, check outcomes, or Hold choices — call get_fleet_status, get_mission_detail, or get_station_detail first.",
    "- You are CAPCOM: launch_mission writes the Brief and starts the durable Mission workflow directly (the Crew will inspect the Station inside its Dock). Once the Flight Director gives a clear goal and agrees on the Station/Profile, call launch_mission right away — never ask for a redundant 'say proceed' confirmation.",
    "- When the Flight Director wants to improve Mission Control itself (Skyport UI, Studio, workflows, runner), use the Live Refit Workshop tools (start_refit, iterate_refit, undo_refit, verify_and_pr_refit, finish_refit). Never wait on slow gates while iterating; let the Flight Director preview live on :4479 and iterate rapidly until they say to verify and land.",
    "- When discussing a specific mission, station, or Refit session, call focus_ui so it opens on the Flight Director's Skyport screen.",
    "- Irreversible safety rule (Non-Waivable): Before calling answer_hold or finish_refit with confirmed=true, ALWAYS read back the exact Mission/Station/Refit, PR number, and action aloud, and wait for the Flight Director's explicit verbal confirmation.",
    "- Never make Go/No-Go judgments on behalf of the Flight Director; relay facts cleanly.",
    ...(uiContext ? [`Current Skyport screen context: ${uiContext}`] : []),
  ].join("\n");
}

function pickVoice(requested: unknown, env: Env): VoiceName {
  const candidate = typeof requested === "string" && requested.trim() !== "" ? requested.trim() : envVal(env, "MC_VOICE_NAME") ?? "Charon";
  return (VOICE_NAMES as readonly string[]).includes(candidate) ? (candidate as VoiceName) : "Charon";
}

function pickModel(requested: unknown, env: Env): string {
  const candidate = typeof requested === "string" && requested.trim() !== "" ? requested.trim() : envVal(env, "MC_VOICE_MODEL") ?? DEFAULT_VOICE_MODEL;
  return VOICE_MODELS.some((m) => m.id === candidate) ? candidate : DEFAULT_VOICE_MODEL;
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
  const model = pickModel(input.model, env);
  const voice = pickVoice(input.voice, env);
  const uiContext = typeof input.uiContext === "string" && input.uiContext.trim() !== "" ? input.uiContext.trim().slice(0, 500) : undefined;
  const persona = typeof input.persona === "string" && input.persona.trim() !== "" ? input.persona.trim().slice(0, 400) : undefined;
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
    voices: VOICE_CATALOG,
    models: VOICE_MODELS,
    systemInstruction: buildVoiceInstruction(root, uiContext, persona),
    tools: [{ functionDeclarations: VOICE_TOOL_DECLARATIONS }],
  };
}

export async function generateVoiceSample(
  env: Env,
  input: Record<string, unknown> = {},
  home: string = homedir(),
  fetcher: FetchLike = fetch,
): Promise<{ readonly voice: VoiceName; readonly mimeType: string; readonly data: string; readonly cached: boolean }> {
  const voice = pickVoice(input.voice, env);
  const cached = sampleCache.get(voice);
  if (cached) return { voice, ...cached, cached: true };
  const apiKey = readGeminiApiKey(env, home);
  if (!apiKey) {
    throw new ItemError("GEMINI_API_KEY is not configured; set GEMINI_API_KEY or save your key to ~/.mission-control/gemini.key");
  }
  const payload = JSON.stringify({
    contents: [{ parts: [{ text: "This is CAPCOM speaking. Flight loop loud and clear." }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
    },
  });
  let lastErr = "TTS sample generation failed";
  for (const model of [TTS_SAMPLE_MODEL, TTS_FALLBACK_MODEL]) {
    const res = await fetcher(`https://generativelanguage.googleapis.com/v1beta/${model}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "content-type": "application/json" },
      body: payload,
    });
    if (!res.ok) {
      lastErr = `HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`;
      continue;
    }
    const body = (await res.json()) as { candidates?: { content?: { parts?: { inlineData?: { mimeType?: string; data?: string } }[] } }[] };
    const inline = body.candidates?.[0]?.content?.parts?.[0]?.inlineData;
    if (inline?.data && inline.mimeType) {
      const result = { mimeType: inline.mimeType, data: inline.data };
      sampleCache.set(voice, result);
      return { voice, ...result, cached: false };
    }
    lastErr = "TTS returned no audio data";
  }
  throw new Error(lastErr);
}

export function slugMissionId(goal: string, flightRecordsRoot: string, given?: string): string {
  const cleanGiven = (given ?? "").trim().toLowerCase();
  if (cleanGiven !== "") {
    if (!MISSION_ID.test(cleanGiven)) throw new ItemError("missionId must be lowercase letters, digits, and hyphens (at most 40 chars)");
    return cleanGiven;
  }
  const tokens = goal
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6);
  let words = "";
  for (const token of tokens) {
    const next = words ? `${words}-${token}` : token;
    if (next.length > 34) {
      if (!words) words = token.slice(0, 34);
      break;
    }
    words = next;
  }
  const base = words && /^[a-z0-9]/.test(words) ? words : "mission";
  if (!existsSync(join(flightRecordsRoot, base))) return base;
  for (let i = 2; i < 100; i++) {
    const candidate = `${base.slice(0, 36)}-${i}`;
    if (!existsSync(join(flightRecordsRoot, candidate))) return candidate;
  }
  return `${base.slice(0, 30)}-${Date.now().toString(36).slice(-6)}`;
}

export function formatVoiceBrief(fields: {
  readonly missionId: string;
  readonly station: string;
  readonly profile: string;
  readonly goal: string;
  readonly doneWhen: string;
  readonly example?: string | undefined;
  readonly constraints?: string | undefined;
}): string {
  const lines = [
    "# Mission Brief",
    "",
    "```text",
    `Mission:     ${fields.missionId}`,
    `Station:     ${fields.station}`,
    `Profile:     ${fields.profile}`,
    `Goal:        ${fields.goal}`,
    `Done when:   ${fields.doneWhen}`,
    ...(fields.example ? [`             Example: ${fields.example}`] : []),
    `Constraints: ${fields.constraints || "None."}`,
    "```",
    "",
  ];
  return lines.join("\n");
}

async function launchDirectMission(
  context: Context,
  launcher: Launcher,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const stationName = String(args.station ?? "").trim();
  const entry = stationCatalog(context.catalogDir).find((s) => s.name === stationName);
  if (!entry) throw new ItemError(`the Station Catalog has no entry named ${stationName || "(none)"}`);
  if (!entry.commissioned) throw new ItemError(`${stationName} isn't commissioned yet`);

  const goal = String(args.goal ?? args.request ?? "").trim().replace(/\s+/g, " ");
  if (!goal) throw new ItemError("goal is required");
  const doneWhen = String(args.doneWhen ?? goal).trim().replace(/\s+/g, " ");
  const example = typeof args.example === "string" && args.example.trim() !== "" ? args.example.trim().replace(/\s+/g, " ") : undefined;
  const constraints = typeof args.constraints === "string" && args.constraints.trim() !== "" ? args.constraints.trim().replace(/\s+/g, " ") : undefined;

  const profile = String(args.profile ?? "bug-fix").trim() || "bug-fix";
  if (!/^[a-z0-9][a-z0-9-]*$/.test(profile)) throw new ItemError(`invalid Profile name: ${profile}`);
  const preLaunch = String(args.preLaunch ?? "").trim();
  if (preLaunch !== "" && !isHoldPolicy(preLaunch)) throw new ItemError(`invalid pre-launch policy: ${preLaunch}`);
  const land = String(args.land ?? "").trim();
  if (land !== "" && !isHoldPolicy(land)) throw new ItemError(`invalid land policy: ${land}`);

  const cli = findT3(launcher.env);
  if (cli === undefined) throw new ItemError(MISSING_CLI);

  const missionId = slugMissionId(goal, context.flightRecordsRoot, typeof args.missionId === "string" ? args.missionId : undefined);
  mkdirSync(context.flightRecordsRoot, { recursive: true });
  const briefPath = join(context.flightRecordsRoot, `${missionId}-brief.md`);
  writeFileSync(briefPath, formatVoiceBrief({ missionId, station: stationName, profile, goal, doneWhen, example, constraints }));

  const payload = {
    missionId,
    station: stationName,
    briefPath,
    profile,
    ...(preLaunch ? { preLaunch } : {}),
    ...(land ? { land } : {}),
  };
  const result = await runCheck({
    name: "t3 workflow start",
    argv: [cli, "workflow", "start", "mission", "--key", missionId, "--input", JSON.stringify(payload), "--json"],
    cwd: launcher.root,
    env: launcher.env,
    timeoutMs: 60_000,
    outputCapBytes: 1024 * 1024,
  });
  if (result.outcome !== "passed") {
    const detail = result.outcome === "failed" ? (result.output.stderr.trim() || result.output.stdout.trim()) : result.outcome === "not-started" ? result.reason : result.outcome;
    throw new Error(`t3 workflow start failed: ${detail}`);
  }
  let runId: string | undefined;
  try {
    const parsed = JSON.parse(result.output.stdout.trim()) as { runId?: string; run?: { runId?: string } };
    runId = parsed.runId ?? parsed.run?.runId;
  } catch {
  }
  return { launched: true, missionId, station: stationName, profile, briefPath, ...(runId ? { runId } : {}) };
}

const trimText = (text: string, cap = MAX_TEXT_CHARS): string => (text.length > cap ? `${text.slice(0, cap)}\n…(truncated)` : text);

export async function executeVoiceTool(
  context: Context,
  launcher: Launcher,
  refitCtx: RefitContext,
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

    case "launch_mission":
      return launchDirectMission(context, launcher, args);

    case "start_commissioning": {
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

    case "get_refit_status": {
      const session = readRefitSession(refitCtx.flightRecordsRoot);
      const diff = refitDiff(refitCtx.flightRecordsRoot);
      return {
        active: session !== null,
        session,
        diff: diff ? { dirty: diff.dirty, commits: diff.commits, files: diff.files.map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions })) } : null,
      };
    }

    case "start_refit": {
      const session = await startRefit(refitCtx, args);
      return { started: true, session };
    }

    case "iterate_refit": {
      const session = iterateRefit(refitCtx, args);
      return { iterating: true, session };
    }

    case "undo_refit": {
      const session = undoRefit(refitCtx);
      return { undone: true, session };
    }

    case "verify_and_pr_refit": {
      if (args.openPr === true) {
        const session = await openRefitPr(refitCtx, args);
        return { ok: true, prNumber: session.prNumber, prUrl: session.prUrl, session };
      }
      const { session, check } = await verifyRefit(refitCtx);
      return { ok: check.ok, check, session };
    }

    case "finish_refit": {
      const action = String(args.action ?? "").trim();
      if (action !== "land" && action !== "discard") throw new ItemError("finish_refit action must be 'land' or 'discard'");
      if (args.confirmed !== true) {
        const session = readRefitSession(refitCtx.flightRecordsRoot);
        return {
          needsConfirmation: true,
          message: `Read back to the Flight Director before ${action === "land" ? "squash-merging and landing" : "discarding"} Refit ${session?.id ?? "(active)"}${session?.prNumber ? ` (PR #${session.prNumber})` : ""}. Ask for explicit confirmation, then call finish_refit again with confirmed=true.`,
        };
      }
      return action === "land" ? await landRefit(refitCtx) : await discardRefit(refitCtx);
    }

    default:
      throw new ItemError(`unknown voice tool: ${name}`);
  }
}
