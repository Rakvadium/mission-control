import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { git } from "../runner/git.ts";
import { runCheck } from "../runner/run-check.ts";
import { ItemError } from "./items.ts";
import { findT3, MISSING_CLI } from "./launch.ts";

export type RefitCheckStep = { readonly name: string; readonly ok: boolean; readonly detail: string };
export type RefitCheckSummary = { readonly ok: boolean; readonly summary: string; readonly ranAt: string; readonly steps: readonly RefitCheckStep[] };
export type RefitStatus = "starting" | "ready" | "working" | "verifying" | "verified" | "pr-open" | "failed";

export type RefitSession = {
  readonly id: string;
  readonly goal: string;
  readonly branch: string;
  readonly baseSha: string;
  readonly worktreePath: string;
  readonly previewPort: number;
  readonly previewUrl: string;
  readonly previewPid?: number | undefined;
  readonly crewThreadId?: string | undefined;
  readonly status: RefitStatus;
  readonly detail: string;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly turns: number;
  readonly tweaks?: readonly string[] | undefined;
  readonly lastReply?: string | undefined;
  readonly lastError?: string | undefined;
  readonly lastCheck?: RefitCheckSummary | undefined;
  readonly prNumber?: number | undefined;
  readonly prUrl?: string | undefined;
};

export type RefitDiff = {
  readonly dirty: readonly string[];
  readonly commits: readonly { readonly sha: string; readonly subject: string }[];
  readonly files: readonly { readonly path: string; readonly additions: number; readonly deletions: number; readonly patch: string }[];
  readonly truncated: boolean;
};

export type RefitContext = {
  readonly root: string;
  readonly docksRoot: string;
  readonly flightRecordsRoot: string;
  readonly env: Readonly<Record<string, string>>;
  readonly previewPort?: number | undefined;
};

const PROVIDERS: Readonly<Record<string, string>> = {
  "claude-code": "claudeAgent",
  codex: "codex",
  antigravity: "antigravity",
  "grok-build": "cursor",
  cursor: "cursor",
  muse: "muse",
};
const DEFAULT_PREVIEW_PORT = 4479;
const MAX_PATCH_CHARS = 48 * 1024;
const CMD_TIMEOUT_MS = 180_000;
const CREW_TIMEOUT_MS = 25 * 60 * 1000;

export const refitFile = (flightRecordsRoot: string): string => join(flightRecordsRoot, "_refit", "active.json");

export function readRefitSession(flightRecordsRoot: string): RefitSession | null {
  const file = refitFile(flightRecordsRoot);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as RefitSession;
    return parsed && typeof parsed.id === "string" && typeof parsed.worktreePath === "string" ? parsed : null;
  } catch {
    return null;
  }
}

export function writeRefitSession(flightRecordsRoot: string, session: RefitSession): RefitSession {
  const dir = join(flightRecordsRoot, "_refit");
  mkdirSync(dir, { recursive: true });
  const next: RefitSession = { ...session, updatedAt: new Date().toISOString() };
  const file = refitFile(flightRecordsRoot);
  writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  return next;
}

export function clearRefitSession(flightRecordsRoot: string): void {
  const file = refitFile(flightRecordsRoot);
  if (existsSync(file)) {
    try {
      unlinkSync(file);
    } catch {
    }
  }
}

export function refitSlug(goal: string, given?: string): string {
  const clean = (given ?? "").trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  if (clean) return clean.slice(0, 32).replace(/-+$/, "");
  const tokens = goal.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean).slice(0, 4);
  let out = "";
  for (const t of tokens) {
    const next = out ? `${out}-${t}` : t;
    if (next.length > 26) {
      if (!out) out = t.slice(0, 26);
      break;
    }
    out = next;
  }
  return out || `workshop-${Date.now().toString(36).slice(-5)}`;
}

function crewFlags(root: string): string[] {
  const roster = JSON.parse(readFileSync(join(root, "ground-support", "crew-roster.json"), "utf8")) as {
    crew?: { harness?: string; model?: string; options?: Record<string, string> };
  };
  const entry = roster.crew;
  if (!entry?.harness || !entry.model) throw new ItemError("the Crew Roster has no crew entry");
  const provider = PROVIDERS[entry.harness];
  if (!provider) throw new ItemError(`unknown T3 provider for crew harness ${entry.harness}`);
  const flags = ["--provider", provider, "--model", entry.model];
  for (const [k, v] of Object.entries(entry.options ?? {})) flags.push("--option", `${k}=${v}`);
  return flags;
}

async function runCmd(argv: readonly [string, ...string[]], cwd: string, env: Readonly<Record<string, string>>, input?: string, timeoutMs = CMD_TIMEOUT_MS): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  const res = await runCheck({
    name: argv[0],
    argv,
    cwd,
    env: { ...env, GIT_TERMINAL_PROMPT: "0" },
    timeoutMs,
    outputCapBytes: 4 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  });
  if (res.outcome === "passed") return { ok: true, stdout: res.output.stdout.trim(), stderr: res.output.stderr.trim() };
  if (res.outcome === "failed") return { ok: false, stdout: res.output.stdout.trim(), stderr: res.output.stderr.trim() || `exit ${res.exitCode}` };
  if (res.outcome === "timed-out") return { ok: false, stdout: "", stderr: `timed out after ${Math.round(timeoutMs / 1000)}s` };
  return { ok: false, stdout: "", stderr: res.reason };
}

function linkNodeModules(mainRoot: string, worktreePath: string): void {
  const src = join(mainRoot, "ground-support", "runner", "node_modules");
  const dst = join(worktreePath, "ground-support", "runner", "node_modules");
  if (!existsSync(src) || existsSync(dst)) return;
  try {
    symlinkSync(src, dst, process.platform === "win32" ? "junction" : "dir");
  } catch {
  }
}

function unlinkNodeModules(worktreePath: string): void {
  const dst = join(worktreePath, "ground-support", "runner", "node_modules");
  if (!existsSync(dst)) return;
  try {
    unlinkSync(dst);
  } catch {
    try {
      rmSync(dst, { recursive: true, force: true });
    } catch {
    }
  }
}

function stopPid(pid: number | undefined): void {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  try {
    process.kill(pid);
  } catch {
  }
}

function spawnPreviewServer(mainRoot: string, worktreePath: string, port: number, refitId: string, env: Readonly<Record<string, string>>): number | undefined {
  const serverPath = join(worktreePath, "ground-support", "studio", "server.ts");
  if (!existsSync(serverPath)) return undefined;
  const child = spawn(process.execPath, [serverPath], {
    cwd: worktreePath,
    detached: true,
    stdio: "ignore",
    env: {
      ...env,
      MC_STUDIO_PORT: String(port),
      MC_STUDIO_HOST: env.MC_STUDIO_HOST ?? "0.0.0.0",
      MC_REFIT_PREVIEW: "1",
      MC_REFIT_ID: refitId,
      MC_MAIN_ROOT: mainRoot,
    },
  });
  child.unref();
  return child.pid;
}

function parseThreadReply(raw: string): { threadId?: string | undefined; text: string } {
  const trimmed = raw.trim();
  try {
    const parsed = JSON.parse(trimmed) as { threadId?: string; thread?: { threadId?: string }; id?: string; text?: string; reply?: string };
    return {
      threadId: parsed.threadId ?? parsed.thread?.threadId ?? parsed.id,
      text: (parsed.text ?? parsed.reply ?? "").trim(),
    };
  } catch {
    const id = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(trimmed)?.[0];
    return { threadId: id, text: trimmed };
  }
}

function initialCrewPrompt(session: RefitSession, instruction: string): string {
  return [
    `You are the Refit Crew working inside a live Mission Control Drydock worktree: ${session.worktreePath} (branch ${session.branch}).`,
    "",
    "Read `AGENTS.md` in this worktree first and follow every rule under 'Changing Mission Control':",
    "- Subtract before you add; take the smallest first-principles change.",
    "- Write ZERO comments in code.",
    "- Keep `GLOSSARY.md` current if adding a new concept.",
    "- Never touch `stations/lone-exo.md` or anything outside this worktree.",
    "",
    "Workflow for Live Refit Workshop:",
    "- Make the requested edit directly in this worktree so the Flight Director's live preview server reloads immediately.",
    "- Do NOT push, open PRs, or run slow full-repo tests on small UI iterations (quick `node --check` on edited `.js` files is great).",
    "- Keep replies brief (1-3 sentences): state what you changed so CAPCOM can read it back to the Flight Director.",
    "",
    `Session: ${session.goal}`,
    `First tweak: ${instruction}`,
  ].join("\n");
}

function followUpPrompt(instruction: string, uiContext?: string): string {
  return [
    ...(uiContext ? [`Flight Director's current Skyport view: ${uiContext}`] : []),
    `Next Refit tweak from the Flight Director:`,
    instruction,
    "",
    "Apply this edit directly in the Refit worktree (zero code comments, minimal change, no git push). Reply in 1-2 sentences with what changed.",
  ].join("\n");
}

function detectServerTsChanged(worktreePath: string, baseSha: string): boolean {
  try {
    const diff = git(worktreePath, ["diff", "--name-only", baseSha]);
    const untracked = git(worktreePath, ["ls-files", "--others", "--exclude-standard"]);
    const all = `${diff}\n${untracked}`.split(/\r?\n/).filter(Boolean);
    return all.some((file) => /^ground-support\/studio\/[^/]+\.ts$/.test(file) && !file.endsWith(".test.ts"));
  } catch {
    return false;
  }
}

function runCrewTurnBackground(
  ctx: RefitContext,
  sessionId: string,
  mode: "start" | "send",
  prompt: string,
): void {
  const cli = findT3(ctx.env);
  if (!cli) return;
  void (async () => {
    const current = readRefitSession(ctx.flightRecordsRoot);
    if (!current || current.id !== sessionId) return;
    let res: { ok: boolean; stdout: string; stderr: string };
    if (mode === "start" || !current.crewThreadId) {
      res = await runCmd(
        [cli, "thread", "start", "--title", `Refit: ${current.id}`, ...crewFlags(ctx.root), "--wait", "--json", current.worktreePath, "-"],
        ctx.root,
        ctx.env,
        prompt,
        CREW_TIMEOUT_MS,
      );
    } else {
      res = await runCmd(
        [cli, "thread", "send", "--wait", "--json", current.crewThreadId, "-"],
        ctx.root,
        ctx.env,
        prompt,
        CREW_TIMEOUT_MS,
      );
    }
    const latest = readRefitSession(ctx.flightRecordsRoot);
    if (!latest || latest.id !== sessionId) return;
    if (!res.ok) {
      writeRefitSession(ctx.flightRecordsRoot, {
        ...latest,
        status: "failed",
        detail: "Refit Crew turn failed",
        lastError: (res.stderr || res.stdout).slice(0, 500),
      });
      return;
    }
    const parsed = parseThreadReply(res.stdout);
    let nextPid = latest.previewPid;
    if (detectServerTsChanged(latest.worktreePath, latest.baseSha)) {
      stopPid(latest.previewPid);
      nextPid = spawnPreviewServer(ctx.root, latest.worktreePath, latest.previewPort, latest.id, ctx.env);
    }
    writeRefitSession(ctx.flightRecordsRoot, {
      ...latest,
      crewThreadId: parsed.threadId ?? latest.crewThreadId,
      previewPid: nextPid,
      status: latest.prNumber ? "pr-open" : "ready",
      detail: `Ready on preview :${latest.previewPort}`,
      turns: latest.turns + 1,
      lastReply: parsed.text.slice(0, 1200) || "Applied the requested changes.",
      lastError: undefined,
      lastCheck: undefined,
    });
  })();
}

export async function startRefit(
  ctx: RefitContext,
  input: Record<string, unknown>,
): Promise<RefitSession> {
  const existing = readRefitSession(ctx.flightRecordsRoot);
  if (existing && existsSync(existing.worktreePath)) {
    throw new ItemError(`a Refit session (${existing.id}) is already active; iterate on it, ship it, or discard it first`);
  }
  const title = String(input.title ?? "").trim();
  const goal = String(input.goal ?? "").trim();
  const label = title || goal || "Live Refit Workshop";
  const cli = findT3(ctx.env);
  if (!cli) throw new ItemError(MISSING_CLI);

  const id = refitSlug(title || goal, typeof input.slug === "string" ? input.slug : undefined);
  const branch = `refit/${id}`;
  const worktreePath = join(ctx.docksRoot, `mc-refit-${id}`);
  const baseSha = git(ctx.root, ["rev-parse", "HEAD"]);
  mkdirSync(ctx.docksRoot, { recursive: true });

  const add = await runCmd(["git", "worktree", "add", worktreePath, "-B", branch, baseSha], ctx.root, ctx.env);
  if (!add.ok) throw new Error(`git worktree add failed: ${add.stderr || add.stdout}`);
  linkNodeModules(ctx.root, worktreePath);

  const proj = await runCmd([cli, "project", "add", "--title", `mc-refit-${id}`, worktreePath], ctx.root, ctx.env);
  if (!proj.ok && !/already/i.test(`${proj.stdout} ${proj.stderr}`)) {
    throw new Error(`t3 project add failed: ${proj.stderr || proj.stdout}`);
  }

  const previewPort = ctx.previewPort ?? DEFAULT_PREVIEW_PORT;
  const previewPid = spawnPreviewServer(ctx.root, worktreePath, previewPort, id, ctx.env);
  const now = new Date().toISOString();
  const session = writeRefitSession(ctx.flightRecordsRoot, {
    id,
    goal: label,
    branch,
    baseSha,
    worktreePath,
    previewPort,
    previewUrl: `http://localhost:${previewPort}`,
    previewPid,
    status: goal ? "working" : "ready",
    detail: goal ? "Crew applying initial Refit pass" : `Drydock ready on preview :${previewPort}`,
    startedAt: now,
    updatedAt: now,
    turns: 0,
    tweaks: goal ? [goal] : [],
  });

  if (goal) runCrewTurnBackground(ctx, id, "start", initialCrewPrompt(session, goal));
  return session;
}

export function iterateRefit(
  ctx: RefitContext,
  input: Record<string, unknown>,
): RefitSession {
  const session = readRefitSession(ctx.flightRecordsRoot);
  if (!session || !existsSync(session.worktreePath)) throw new ItemError("no active Refit session; start one first");
  if (session.status === "working" || session.status === "verifying") {
    throw new ItemError(`Refit ${session.id} is currently ${session.status}; wait a moment for it to finish`);
  }
  const instruction = String(input.instruction ?? "").trim();
  if (!instruction) throw new ItemError("instruction is empty");
  const uiContext = typeof input.uiContext === "string" && input.uiContext.trim() ? input.uiContext.trim() : undefined;

  const isFirst = !session.crewThreadId;
  const tweaks = [...(session.tweaks ?? []), instruction];
  const updated = writeRefitSession(ctx.flightRecordsRoot, {
    ...session,
    tweaks,
    status: "working",
    detail: "Crew applying tweak",
    lastError: undefined,
  });
  const firstPromptText = uiContext ? `${instruction}\n(Current Skyport view: ${uiContext})` : instruction;
  runCrewTurnBackground(
    ctx,
    session.id,
    isFirst ? "start" : "send",
    isFirst ? initialCrewPrompt(updated, firstPromptText) : followUpPrompt(instruction, uiContext),
  );
  return updated;
}

export function undoRefit(ctx: RefitContext): RefitSession {
  const session = readRefitSession(ctx.flightRecordsRoot);
  if (!session || !existsSync(session.worktreePath)) throw new ItemError("no active Refit session");
  if (session.status === "working" || session.status === "verifying") throw new ItemError("Refit is currently busy");
  const dirty = git(session.worktreePath, ["status", "--porcelain"]);
  if (dirty !== "") {
    git(session.worktreePath, ["checkout", "--", "."]);
    git(session.worktreePath, ["clean", "-fd"]);
    return writeRefitSession(ctx.flightRecordsRoot, {
      ...session,
      status: "ready",
      detail: "Reverted uncommitted edits in preview worktree",
      lastCheck: undefined,
    });
  }
  const head = git(session.worktreePath, ["rev-parse", "HEAD"]);
  if (head === session.baseSha) throw new ItemError("nothing to undo; worktree matches base");
  git(session.worktreePath, ["reset", "--hard", "HEAD~1"]);
  return writeRefitSession(ctx.flightRecordsRoot, {
    ...session,
    status: "ready",
    detail: "Reverted last Refit commit",
    lastCheck: undefined,
  });
}

export function refitDiff(flightRecordsRoot: string): RefitDiff | null {
  const session = readRefitSession(flightRecordsRoot);
  if (!session || !existsSync(session.worktreePath)) return null;
  try {
    const dirtyRaw = git(session.worktreePath, ["status", "--porcelain"]);
    const dirty = dirtyRaw ? dirtyRaw.split(/\r?\n/).filter(Boolean) : [];
    const logRaw = git(session.worktreePath, ["log", "--format=%H%x09%s", `${session.baseSha}..HEAD`]);
    const commits = logRaw
      ? logRaw.split(/\r?\n/).filter(Boolean).map((line) => {
          const [sha = "", ...rest] = line.split("\t");
          return { sha: sha.slice(0, 7), subject: rest.join("\t") };
        })
      : [];
    const statRaw = git(session.worktreePath, ["diff", "--numstat", session.baseSha]);
    const stats = new Map<string, { additions: number; deletions: number }>();
    for (const line of statRaw.split(/\r?\n/).filter(Boolean)) {
      const [add = "0", del = "0", ...parts] = line.split("\t");
      const file = parts.join("\t");
      if (file) stats.set(file, { additions: Number(add) || 0, deletions: Number(del) || 0 });
    }
    const rawPatch = git(session.worktreePath, ["diff", "--no-color", "--unified=3", session.baseSha]);
    const truncated = rawPatch.length > MAX_PATCH_CHARS;
    const slice = truncated ? rawPatch.slice(0, MAX_PATCH_CHARS) : rawPatch;
    const patches = new Map<string, string>();
    for (const section of slice.split(/^diff --git /m).filter(Boolean)) {
      const firstLine = section.split(/\r?\n/, 1)[0] ?? "";
      const file = / b\/(.+)$/.exec(firstLine)?.[1] ?? "";
      const hunk = section.indexOf("\n@@");
      if (file) patches.set(file, hunk === -1 ? section.trim() : section.slice(hunk + 1).trimEnd());
    }
    const paths = [...new Set([...stats.keys(), ...patches.keys()])];
    const files = paths.map((path) => ({
      path,
      additions: stats.get(path)?.additions ?? 0,
      deletions: stats.get(path)?.deletions ?? 0,
      patch: patches.get(path) ?? "",
    }));
    return { dirty, commits, files, truncated };
  } catch {
    return null;
  }
}

export function changedCodeFiles(worktreePath: string, baseSha: string): string[] {
  const diff = git(worktreePath, ["diff", "--name-only", baseSha]);
  const untracked = git(worktreePath, ["ls-files", "--others", "--exclude-standard"]);
  return [...new Set(`${diff}\n${untracked}`.split(/\r?\n/).filter(Boolean))].filter((f) => /\.(ts|js|mjs)$/i.test(f) && existsSync(join(worktreePath, f)));
}

export async function verifyRefit(ctx: RefitContext): Promise<{ session: RefitSession; check: RefitCheckSummary }> {
  const session = readRefitSession(ctx.flightRecordsRoot);
  if (!session || !existsSync(session.worktreePath)) throw new ItemError("no active Refit session");
  if (session.status === "working" || session.status === "verifying") throw new ItemError("Refit is currently busy");

  writeRefitSession(ctx.flightRecordsRoot, { ...session, status: "verifying", detail: "Running Mission Control checks" });
  const steps: RefitCheckStep[] = [];
  const codeFiles = changedCodeFiles(session.worktreePath, session.baseSha);

  const commentHits: string[] = [];
  for (const rel of codeFiles) {
    const lines = readFileSync(join(session.worktreePath, rel), "utf8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (/^\s*(\/\/|\/\*)/.test(line)) commentHits.push(`${rel}:${idx + 1}`);
    });
  }
  steps.push({
    name: "no-comments",
    ok: commentHits.length === 0,
    detail: commentHits.length === 0 ? `${codeFiles.length} code files clean` : `comment lines found: ${commentHits.slice(0, 5).join(", ")}`,
  });

  const jsFiles = codeFiles.filter((f) => f.endsWith(".js"));
  let jsOk = true;
  let jsDetail = jsFiles.length ? `${jsFiles.length} JS files valid` : "no JS files changed";
  for (const rel of jsFiles) {
    const r = await runCmd([process.execPath, "--check", join(session.worktreePath, rel)], session.worktreePath, ctx.env);
    if (!r.ok) {
      jsOk = false;
      jsDetail = `${basename(rel)}: ${(r.stderr || r.stdout).split(/\r?\n/)[0] ?? "syntax error"}`;
      break;
    }
  }
  steps.push({ name: "js-syntax", ok: jsOk, detail: jsDetail });

  const tscBin = join(session.worktreePath, "ground-support", "runner", "node_modules", ".bin", process.platform === "win32" ? "tsc.cmd" : "tsc");
  const tsc = existsSync(tscBin)
    ? await runCmd([tscBin, "--noEmit", "-p", join(session.worktreePath, "ground-support", "runner", "tsconfig.json")], session.worktreePath, ctx.env)
    : await runCmd(["npm", "--prefix", "ground-support/runner", "run", "typecheck"], session.worktreePath, ctx.env);
  steps.push({ name: "typecheck", ok: tsc.ok, detail: tsc.ok ? "tsc --noEmit clean" : (tsc.stdout || tsc.stderr).slice(0, 240) });

  const studioTests = await runCmd([process.execPath, "--test", "ground-support/studio/*.test.ts", "ground-support/workflows/*.test.ts"], session.worktreePath, ctx.env);
  steps.push({
    name: "tests",
    ok: studioTests.ok,
    detail: studioTests.ok ? "studio & workflow tests passed" : (studioTests.stderr || studioTests.stdout).slice(-260),
  });

  const ok = steps.every((s) => s.ok);
  const check: RefitCheckSummary = {
    ok,
    summary: ok ? "All Refit checks passed" : `Failed: ${steps.filter((s) => !s.ok).map((s) => s.name).join(", ")}`,
    ranAt: new Date().toISOString(),
    steps,
  };
  const next = writeRefitSession(ctx.flightRecordsRoot, {
    ...session,
    status: ok ? (session.prNumber ? "pr-open" : "verified") : "failed",
    detail: check.summary,
    lastCheck: check,
    lastError: ok ? undefined : check.summary,
  });
  return { session: next, check };
}

export function formatRefitPr(session: RefitSession, titleOverride?: string): { title: string; body: string } {
  const raw = (titleOverride ?? "").trim() || session.goal;
  const title = /^refit:/i.test(raw) ? raw.slice(0, 72) : `Refit: ${raw.slice(0, 65)}`;
  const tweaks = (session.tweaks ?? []).filter((t) => t.trim() !== "");
  const sections = [`## Refit`, "", raw];
  if (tweaks.length > 0) {
    sections.push("", "### Tweaks", ...tweaks.map((t) => `- ${t.replace(/\r?\n+/g, " ")}`));
  }
  sections.push("", "Verified in Live Refit Workshop (`no-comments`, `js-syntax`, `typecheck`, `studio & workflow tests`).");
  return { title, body: sections.join("\n") };
}

export async function openRefitPr(ctx: RefitContext, input: Record<string, unknown> = {}): Promise<RefitSession> {
  const { session: verified, check } = await verifyRefit(ctx);
  if (!check.ok) throw new ItemError(`Refit checks failed (${check.summary}); fix before opening PR`);

  const titleOverride = typeof input.title === "string" ? input.title.trim() : "";
  const session = titleOverride ? writeRefitSession(ctx.flightRecordsRoot, { ...verified, goal: titleOverride }) : verified;
  const pr = formatRefitPr(session, titleOverride);

  const dirty = git(session.worktreePath, ["status", "--porcelain"]);
  if (dirty !== "") {
    const add = await runCmd(["git", "add", "-A"], session.worktreePath, ctx.env);
    if (!add.ok) throw new Error(`git add failed: ${add.stderr}`);
    const commit = await runCmd(["git", "commit", "-m", pr.title], session.worktreePath, ctx.env);
    if (!commit.ok) throw new Error(`git commit failed: ${commit.stderr || commit.stdout}`);
  }
  const ahead = git(session.worktreePath, ["log", "--oneline", `${session.baseSha}..HEAD`]);
  if (!ahead) throw new ItemError("no changes in the Refit worktree to open a PR with");

  const push = await runCmd(["git", "push", "-u", "origin", session.branch], session.worktreePath, ctx.env);
  if (!push.ok) throw new Error(`git push failed: ${push.stderr || push.stdout}`);

  let prNumber = session.prNumber;
  let prUrl = session.prUrl;
  if (!prNumber) {
    const created = await runCmd(
      ["gh", "pr", "create", "--base", "main", "--head", session.branch, "--title", pr.title, "--body", pr.body],
      session.worktreePath,
      ctx.env,
    );
    if (!created.ok) throw new Error(`gh pr create failed: ${created.stderr || created.stdout}`);
    prUrl = created.stdout.split(/\r?\n/).find((l) => /^https?:\/\//.test(l.trim()))?.trim() ?? created.stdout.trim();
    const match = /\/pull\/(\d+)/.exec(prUrl);
    if (match) prNumber = Number(match[1]);
  }
  return writeRefitSession(ctx.flightRecordsRoot, {
    ...session,
    status: "pr-open",
    detail: prNumber ? `PR #${prNumber} open and ready to land` : "Refit PR open",
    prNumber,
    prUrl,
  });
}

async function teardownWorktree(ctx: RefitContext, session: RefitSession): Promise<void> {
  stopPid(session.previewPid);
  const cli = findT3(ctx.env);
  if (cli) await runCmd([cli, "project", "remove", "--force", session.worktreePath], ctx.root, ctx.env);
  unlinkNodeModules(session.worktreePath);
  await runCmd(["git", "worktree", "remove", "--force", session.worktreePath], ctx.root, ctx.env);
  if (existsSync(session.worktreePath)) {
    try {
      rmSync(session.worktreePath, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
    } catch {
      if (process.platform === "win32") await runCmd(["cmd", "/c", "rd", "/s", "/q", session.worktreePath], ctx.root, ctx.env);
    }
  }
  await runCmd(["git", "worktree", "prune"], ctx.root, ctx.env);
  await runCmd(["git", "branch", "-D", session.branch], ctx.root, ctx.env);
  clearRefitSession(ctx.flightRecordsRoot);
}

export async function discardRefit(ctx: RefitContext): Promise<{ discarded: true; id: string }> {
  const session = readRefitSession(ctx.flightRecordsRoot);
  if (!session) throw new ItemError("no active Refit session");
  await teardownWorktree(ctx, session);
  return { discarded: true, id: session.id };
}

export async function landRefit(ctx: RefitContext): Promise<{ landed: true; id: string; prNumber?: number | undefined; prUrl?: string | undefined }> {
  let session = readRefitSession(ctx.flightRecordsRoot);
  if (!session || !existsSync(session.worktreePath)) throw new ItemError("no active Refit session");
  if (!session.prNumber) session = await openRefitPr(ctx);
  if (!session.prNumber) throw new Error("could not determine Refit PR number");

  const merged = await runCmd(["gh", "pr", "merge", String(session.prNumber), "--squash", "--delete-branch"], ctx.root, ctx.env);
  if (!merged.ok) throw new Error(`gh pr merge failed: ${merged.stderr || merged.stdout}`);

  const pull = await runCmd(["git", "pull", "--ff-only"], ctx.root, ctx.env);
  if (!pull.ok) throw new Error(`git pull --ff-only failed: ${pull.stderr || pull.stdout}`);

  await runCmd([process.execPath, join(ctx.root, "ground-support", "workflows", "install.ts")], ctx.root, ctx.env);
  await teardownWorktree(ctx, session);
  return { landed: true, id: session.id, prNumber: session.prNumber, prUrl: session.prUrl };
}
