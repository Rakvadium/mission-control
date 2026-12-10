import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, watch } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join, relative, resolve } from "node:path";
import { collectStatuses } from "../runner/cli.ts";
import { homeContext } from "../runner/home.ts";
import { applyImport, exportZip, planImport, previewExport, stageZip, stash, takeStaged, type Staged } from "./archive.ts";
import { attachStation, commissionStation, githubRepos, inspectStation } from "./commission.ts";
import { flightLog, flightPlan } from "./flight.ts";
import { buildGraph, EDITABLE_DIRS } from "./graph.ts";
import { ConflictError, createItem, deleteItem, ItemError, readItemFile, saveItemFile, toPosix } from "./items.ts";
import { launchCommissioning, launchMission, type Launcher, launchUpkeep, messageCapcom, readLaunches, showThread } from "./launch.ts";
import { readPrefs, ROCKET_COLORS, setProposalState, setRocketColor } from "./prefs.ts";
import { proposalBacklog } from "./proposals.ts";
import { detectServerTsChanged, discardRefit, iterateRefit, landRefit, openRefitPr, readRefitSession, type RefitContext, refitDiff, startRefit, undoRefit, verifyRefit } from "./refit.ts";
import { commissioningStates, homeInventory, missionDetail, stationCatalog } from "./skyport.ts";
import { createVoiceSession, executeVoiceTool, generateVoiceSample, voiceStatus } from "./voice.ts";
import { answerWorkflowHold, listWorkflowQuestions, showWorkflowRun } from "./workflows.ts";

const root = resolve(import.meta.dirname, "..", "..");
const mainRoot = process.env.MC_MAIN_ROOT ? resolve(process.env.MC_MAIN_ROOT) : root;
const isInternalRefit = process.env.MC_REFIT_INTERNAL === "1";
const trashDir = join(import.meta.dirname, ".trash");
const backupDir = join(import.meta.dirname, "backups");
const launchesFile = join(import.meta.dirname, "launches.json");
const prefsFile = join(import.meta.dirname, "skyport-prefs.json");
const port = Number(process.env.MC_STUDIO_PORT ?? 4478);
const host = process.env.MC_STUDIO_HOST ?? "127.0.0.1";
const MAX_BODY = 60 * 1024 * 1024;
const staticFiles: Record<string, [string, string]> = {
  "/": ["index.html", "text/html"],
  "/app.js": ["app.js", "text/javascript"],
  "/items.js": ["items.js", "text/javascript"],
  "/style.css": ["style.css", "text/css"],
  "/skyport.js": ["skyport.js", "text/javascript"],
  "/skyport-core.js": ["skyport-core.js", "text/javascript"],
  "/skyport-map.js": ["skyport-map.js", "text/javascript"],
  "/skyport-demo.js": ["skyport-demo.js", "text/javascript"],
  "/skyport.css": ["skyport.css", "text/css"],
  "/flight.js": ["flight.js", "text/javascript"],
  "/flight.css": ["flight.css", "text/css"],
  "/prototypes.js": ["prototypes.js", "text/javascript"],
  "/voice.js": ["voice.js", "text/javascript"],
};
const prototypesDir = join(import.meta.dirname, "public", "prototypes");
const PROTO_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function listPrototypes(): { slug: string; model: string; variants: { id: string; title: string; tagline: string; url: string }[] }[] {
  if (!existsSync(prototypesDir)) return [];
  const entries = readdirSync(prototypesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  return entries.map((slug) => {
    const dir = join(prototypesDir, slug);
    let model = slug;
    const meta = new Map<string, { title?: string; tagline?: string }>();
    const manifestPath = join(dir, "manifest.json");
    if (existsSync(manifestPath)) {
      try {
        const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as { model?: string; variants?: { id?: string; file?: string; title?: string; tagline?: string }[] };
        if (typeof parsed.model === "string" && parsed.model.trim() !== "") model = parsed.model.trim();
        for (const v of parsed.variants ?? []) {
          const key = (v.file ?? (v.id ? `${v.id}.html` : "")).trim();
          if (key) meta.set(key, { ...(typeof v.title === "string" ? { title: v.title } : {}), ...(typeof v.tagline === "string" ? { tagline: v.tagline } : {}) });
        }
      } catch {
      }
    }
    const htmlFiles = readdirSync(dir).filter((f) => /^v[1-5]\.html$/i.test(f)).sort();
    const variants = htmlFiles.map((file) => {
      const id = file.replace(/\.html$/i, "");
      const info = meta.get(file) ?? meta.get(id);
      return { id, title: info?.title ?? `Variation ${id.slice(1)}`, tagline: info?.tagline ?? "", url: `/prototypes/${slug}/${file}` };
    });
    return { slug, model, variants };
  });
}

const clients = new Set<ServerResponse>();
const timers = new Map<string, NodeJS.Timeout>();
const notify = (event: string, file: string): void => {
  clearTimeout(timers.get(event));
  timers.set(event, setTimeout(() => {
    for (const res of clients) res.write(`event: ${event}
data: ${JSON.stringify({ file })}

`);
  }, 150));
};
const watched: [string, boolean, (file: string) => boolean, string][] = isInternalRefit
  ? []
  : [
      ...EDITABLE_DIRS.map((dir): [string, boolean, (file: string) => boolean, string] => [join(root, dir), true, () => true, "change"]),
      [root, false, (file) => file === "AGENTS.md", "change"],
      [join(root, "ground-support"), false, (file) => file === "crew-roster.json", "change"],
      [join(root, "ground-support", "runner"), false, (file) => file.endsWith(".ts") && !file.endsWith(".test.ts"), "change"],
      [homeContext().flightRecordsRoot, true, () => true, "status"],
    ];
for (const [dir, recursive, wanted, event] of watched) {
  if (!existsSync(dir)) continue;
  const watcher = watch(dir, { recursive }, (_event, filename) => {
    if (filename && !wanted(filename)) return;
    if (event === "status") syncRefitRuntime();
    notify(event, filename ?? "");
  });
  watcher.on("error", () => watcher.close());
}

type RefitBackend = { key: string; proc: ChildProcess; port: number | null; ready: Promise<number | null> };
let refitWatcher: { dir: string; close: () => void } | null = null;
let refitBackend: RefitBackend | null = null;

function stopRefitBackend(): void {
  if (!refitBackend) return;
  try {
    refitBackend.proc.kill();
  } catch {
  }
  refitBackend = null;
}

function stopRefitRuntime(): void {
  if (refitWatcher) {
    refitWatcher.close();
    refitWatcher = null;
  }
  stopRefitBackend();
}

function startRefitBackend(worktreePath: string, key: string): void {
  stopRefitBackend();
  const serverPath = join(worktreePath, "ground-support", "studio", "server.ts");
  if (!existsSync(serverPath)) return;
  const proc = spawn(process.execPath, [serverPath], {
    cwd: worktreePath,
    stdio: ["ignore", "pipe", "ignore"],
    env: {
      ...commandEnv(),
      MC_STUDIO_PORT: "0",
      MC_STUDIO_HOST: "127.0.0.1",
      MC_REFIT_INTERNAL: "1",
      MC_MAIN_ROOT: mainRoot,
    },
  });
  let resolved = false;
  const ready = new Promise<number | null>((resolvePort) => {
    const finish = (p: number | null): void => {
      if (resolved) return;
      resolved = true;
      if (refitBackend?.proc === proc) refitBackend.port = p;
      resolvePort(p);
    };
    const timer = setTimeout(() => finish(null), 10_000);
    let buf = "";
    proc.stdout?.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const m = /http:\/\/(?:localhost|127\.0\.0\.1):(\d+)/.exec(buf);
      if (m) {
        clearTimeout(timer);
        finish(Number(m[1]));
      }
    });
    proc.on("exit", () => {
      clearTimeout(timer);
      if (refitBackend?.proc === proc) refitBackend = null;
      finish(null);
    });
  });
  refitBackend = { key, proc, port: null, ready };
}

function syncRefitRuntime(): void {
  if (isInternalRefit) return;
  const session = readRefitSession(homeContext().flightRecordsRoot);
  const wt = session && existsSync(session.worktreePath) ? session.worktreePath : null;
  const pubDir = wt ? join(wt, "ground-support", "studio", "public") : null;
  if (refitWatcher && refitWatcher.dir !== pubDir) {
    refitWatcher.close();
    refitWatcher = null;
  }
  if (pubDir && !refitWatcher && existsSync(pubDir)) {
    const w = watch(pubDir, { recursive: false }, (_event, filename) => {
      if (filename && !/\.(html|css|js|svg)$/i.test(filename)) return;
      notify("reload", filename ?? "");
    });
    w.on("error", () => {
      w.close();
      if (refitWatcher?.dir === pubDir) refitWatcher = null;
    });
    refitWatcher = { dir: pubDir, close: () => w.close() };
  }
  if (!session || !wt) {
    stopRefitBackend();
    return;
  }
  if (session.status === "working" || session.status === "verifying") return;
  if (!detectServerTsChanged(wt, session.baseSha)) {
    stopRefitBackend();
    return;
  }
  const key = `${wt}:${session.turns}:${session.updatedAt}`;
  if (refitBackend?.key !== key) startRefitBackend(wt, key);
}

const isSafeMode = (req: IncomingMessage): boolean => /(?:^|;\s*)mc_refit_safe=1(?:;|$)/.test(req.headers.cookie ?? "");

function activeRefitWorktree(req: IncomingMessage): string | null {
  if (isInternalRefit || isSafeMode(req)) return null;
  const session = readRefitSession(homeContext().flightRecordsRoot);
  return session && existsSync(session.worktreePath) ? session.worktreePath : null;
}

async function proxyToRefitBackend(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  if (!refitBackend) return false;
  const targetPort = refitBackend.port ?? (await refitBackend.ready);
  if (!targetPort) {
    send(res, 502, { error: "Refit backend failed to start — click Undo or open /?safe=1" });
    return true;
  }
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await readBuffer(req);
  await new Promise<void>((done) => {
    const headers: Record<string, string | string[] | undefined> = { ...req.headers, host: `127.0.0.1:${targetPort}` };
    if (body !== undefined) headers["content-length"] = String(body.length);
    const upstream = httpRequest(
      { hostname: "127.0.0.1", port: targetPort, path: req.url ?? "/", method: req.method, headers },
      (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
        upRes.on("end", done);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) send(res, 502, { error: "Refit backend unreachable — click Undo or open /?safe=1" });
      done();
    });
    if (body !== undefined) upstream.write(body);
    upstream.end();
  });
  return true;
}

process.on("exit", stopRefitRuntime);
syncRefitRuntime();

function send(res: ServerResponse, status: number, body: unknown, type = "application/json"): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body) : (body as Buffer));
}

function readBuffer(req: IncomingMessage): Promise<Buffer> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        fail(new ItemError("upload is too large"));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => done(Buffer.concat(chunks)));
    req.on("error", fail);
  });
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.headers["content-type"] !== "application/json") throw new ItemError("expected json");
  return JSON.parse((await readBuffer(req)).toString("utf8")) as Record<string, unknown>;
}

const listBackups = (): { name: string; bytes: number }[] =>
  existsSync(backupDir)
    ? readdirSync(backupDir).filter((f) => f.endsWith(".zip")).sort().reverse().map((name) => ({ name, bytes: statSync(join(backupDir, name)).size }))
    : [];

const commandEnv = (): Record<string, string> => Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));

const launcher = (): Launcher => ({ root: mainRoot, env: commandEnv(), file: launchesFile });
const refitContext = (): RefitContext => {
  const ctx = homeContext();
  return { root: mainRoot, docksRoot: ctx.docksRoot, flightRecordsRoot: ctx.flightRecordsRoot, env: commandEnv() };
};

const describeStaged = (staged: Staged): Record<string, unknown> => ({ token: stash(staged), source: staged.source, scope: staged.scope, plan: planImport(root, staged) });

async function route(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (!isInternalRefit && req.method === "GET" && url.pathname === "/" && url.searchParams.has("safe")) {
    const on = url.searchParams.get("safe") === "1";
    res.writeHead(302, {
      location: "/",
      "set-cookie": on ? "mc_refit_safe=1; Path=/" : "mc_refit_safe=; Path=/; Max-Age=0",
      "cache-control": "no-store",
    });
    res.end();
    return;
  }

  const refitWt = activeRefitWorktree(req);
  const file = staticFiles[url.pathname];
  if (req.method === "GET" && file) {
    const candidate = refitWt ? join(refitWt, "ground-support", "studio", "public", file[0]) : null;
    const target = candidate && existsSync(candidate) ? candidate : join(import.meta.dirname, "public", file[0]);
    return send(res, 200, readFileSync(target), file[1]);
  }
  if (req.method === "GET" && refitWt && /^\/[A-Za-z0-9._-]+$/.test(url.pathname)) {
    const ext = url.pathname.slice(url.pathname.lastIndexOf(".")).toLowerCase();
    const mime = PROTO_MIME[ext];
    const extra = mime ? join(refitWt, "ground-support", "studio", "public", url.pathname.slice(1)) : null;
    if (extra && existsSync(extra)) return send(res, 200, readFileSync(extra), mime!);
  }

  if (
    !isInternalRefit &&
    refitWt &&
    refitBackend &&
    url.pathname.startsWith("/api/") &&
    url.pathname !== "/api/refit" &&
    !url.pathname.startsWith("/api/refit/") &&
    !url.pathname.startsWith("/api/voice/") &&
    url.pathname !== "/api/events"
  ) {
    if (await proxyToRefitBackend(req, res)) return;
  }

  if (req.method === "GET" && url.pathname === "/api/prototypes") return send(res, 200, { models: listPrototypes() });
  if (req.method === "GET" && url.pathname.startsWith("/prototypes/")) {
    const parts = url.pathname.slice("/prototypes/".length).split("/");
    if (parts.length === 2 && /^[a-z0-9-]+$/.test(parts[0]!) && /^[A-Za-z0-9._-]+$/.test(parts[1]!)) {
      const target = join(prototypesDir, parts[0]!, parts[1]!);
      const ext = parts[1]!.slice(parts[1]!.lastIndexOf(".")).toLowerCase();
      if (existsSync(target) && PROTO_MIME[ext]) return send(res, 200, readFileSync(target), PROTO_MIME[ext]!);
    }
    return send(res, 404, { error: "prototype not found" });
  }

  if (req.method === "GET" && url.pathname === "/api/graph") return send(res, 200, buildGraph(root));
  if (req.method === "GET" && url.pathname === "/api/status") return send(res, 200, collectStatuses(homeContext()));
  if (req.method === "GET" && url.pathname === "/api/commissioning") return send(res, 200, commissioningStates(homeContext().flightRecordsRoot));
  if (req.method === "GET" && url.pathname === "/api/stations") return send(res, 200, stationCatalog(homeContext().catalogDir));
  if (req.method === "GET" && url.pathname === "/api/home") return send(res, 200, homeInventory(buildGraph(root)));
  if (req.method === "GET" && url.pathname === "/api/mission") {
    const detail = missionDetail(homeContext(), url.searchParams.get("id") ?? "");
    return detail ? send(res, 200, detail) : send(res, 404, { error: "no such mission in Flight Records" });
  }
  if (req.method === "GET" && url.pathname === "/api/flight-plan") return send(res, 200, flightPlan(root, url.searchParams.get("profile") ?? undefined));
  if (req.method === "GET" && url.pathname === "/api/flight-log") {
    const log = flightLog(homeContext(), url.searchParams.get("mission") ?? "");
    return log ? send(res, 200, log) : send(res, 404, { error: "no such mission in Flight Records" });
  }
  if (req.method === "GET" && url.pathname === "/api/workflows/questions") return send(res, 200, { questions: await listWorkflowQuestions(root, commandEnv()) });
  if (req.method === "GET" && url.pathname === "/api/workflows/run") return send(res, 200, await showWorkflowRun(root, commandEnv(), url.searchParams.get("id")));
  if (req.method === "POST" && url.pathname === "/api/workflows/signal") return send(res, 200, await answerWorkflowHold(root, commandEnv(), await readJson(req)));

  if (req.method === "GET" && url.pathname === "/api/voice/status") return send(res, 200, voiceStatus(commandEnv()));
  if (req.method === "POST" && url.pathname === "/api/voice/session") return send(res, 200, await createVoiceSession(mainRoot, commandEnv(), await readJson(req)));
  if (req.method === "POST" && url.pathname === "/api/voice/sample") return send(res, 200, await generateVoiceSample(commandEnv(), await readJson(req)));
  if (req.method === "POST" && url.pathname === "/api/voice/tool") {
    const body = await readJson(req);
    const name = String(body.name ?? "").trim();
    const args = body.args && typeof body.args === "object" ? (body.args as Record<string, unknown>) : {};
    if (name === "finish_refit" && args.confirmed === true) stopRefitRuntime();
    const result = await executeVoiceTool(homeContext(), launcher(), refitContext(), name, args);
    if (name === "start_refit" || name === "iterate_refit" || name === "undo_refit") syncRefitRuntime();
    if (name === "undo_refit" || (name === "finish_refit" && args.confirmed === true)) notify("reload", "index.html");
    return send(res, 200, { result });
  }

  if (req.method === "GET" && url.pathname === "/api/refit") {
    const records = homeContext().flightRecordsRoot;
    const session = readRefitSession(records);
    const safeMode = isSafeMode(req);
    const preview = Boolean(session && existsSync(session.worktreePath) && !safeMode);
    return send(res, 200, { preview, safeMode, session, diff: refitDiff(records) });
  }
  if (req.method === "POST" && url.pathname === "/api/refit/start") {
    const session = await startRefit(refitContext(), await readJson(req));
    syncRefitRuntime();
    return send(res, 201, { session });
  }
  if (req.method === "POST" && url.pathname === "/api/refit/iterate") {
    const session = iterateRefit(refitContext(), await readJson(req));
    syncRefitRuntime();
    return send(res, 200, { session });
  }
  if (req.method === "POST" && url.pathname === "/api/refit/undo") {
    const session = undoRefit(refitContext());
    syncRefitRuntime();
    notify("reload", "index.html");
    return send(res, 200, { session });
  }
  if (req.method === "POST" && url.pathname === "/api/refit/verify") return send(res, 200, await verifyRefit(refitContext()));
  if (req.method === "POST" && url.pathname === "/api/refit/pr") return send(res, 200, { session: await openRefitPr(refitContext(), await readJson(req)) });
  if (req.method === "POST" && url.pathname === "/api/refit/land") {
    stopRefitRuntime();
    const out = await landRefit(refitContext());
    notify("reload", "index.html");
    return send(res, 200, out);
  }
  if (req.method === "POST" && url.pathname === "/api/refit/discard") {
    stopRefitRuntime();
    const out = await discardRefit(refitContext());
    notify("reload", "index.html");
    return send(res, 200, out);
  }

  if (req.method === "GET" && url.pathname === "/api/events") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    res.write(": connected\n\n");
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/stations/check") {
    const { name } = await readJson(req);
    return send(res, 200, { name, checklist: await inspectStation(root, String(name), commandEnv()) });
  }
  if (req.method === "GET" && url.pathname === "/api/github/repos") return send(res, 200, { repos: await githubRepos(root, commandEnv()) });
  if (req.method === "POST" && url.pathname === "/api/stations/attach") return send(res, 201, await attachStation(root, await readJson(req), commandEnv()));
  if (req.method === "POST" && url.pathname === "/api/stations/commission") {
    const out = await commissionStation(root, String((await readJson(req)).name), commandEnv());
    return send(res, out.commissioned ? 200 : 409, out);
  }

  if (req.method === "POST" && url.pathname === "/api/launch") return send(res, 201, await launchMission(launcher(), await readJson(req)));
  if (req.method === "POST" && url.pathname === "/api/launch/commission") return send(res, 201, await launchCommissioning(launcher(), await readJson(req)));
  if (req.method === "POST" && url.pathname === "/api/launch/upkeep") {
    const records = homeContext().flightRecordsRoot;
    return send(res, 201, await launchUpkeep(launcher(), proposalBacklog(records, readPrefs(prefsFile).proposals), records, await readJson(req)));
  }
  if (req.method === "GET" && url.pathname === "/api/launches") return send(res, 200, readLaunches(launchesFile).reverse());
  if (req.method === "POST" && url.pathname === "/api/launches/message") return send(res, 200, await messageCapcom(launcher(), await readJson(req)));
  if (req.method === "GET" && url.pathname === "/api/launches/thread") return send(res, 200, await showThread(launcher(), url.searchParams.get("id")));

  if (req.method === "GET" && url.pathname === "/api/prefs") return send(res, 200, { rocketColors: ROCKET_COLORS, ...readPrefs(prefsFile) });
  if (req.method === "PUT" && url.pathname === "/api/prefs/rocket") return send(res, 200, setRocketColor(prefsFile, await readJson(req)));
  if (req.method === "GET" && url.pathname === "/api/proposals") return send(res, 200, proposalBacklog(homeContext().flightRecordsRoot, readPrefs(prefsFile).proposals));
  if (req.method === "PUT" && url.pathname === "/api/proposals") return send(res, 200, setProposalState(prefsFile, await readJson(req)));

  if (req.method === "POST" && url.pathname === "/api/items") return send(res, 201, createItem(root, await readJson(req)));
  if (req.method === "DELETE" && url.pathname === "/api/items") return send(res, 200, deleteItem(root, url.searchParams.get("id"), trashDir));

  if (req.method === "POST" && url.pathname === "/api/export/preview") {
    const { ids, withDeps } = await readJson(req);
    return send(res, 200, previewExport(root, buildGraph(root), { ids: Array.isArray(ids) ? ids.map(String) : [], withDeps: withDeps === true }));
  }

  if (req.method === "GET" && url.pathname === "/api/export") {
    const ids = url.searchParams.get("ids")?.split(",").filter(Boolean) ?? [];
    const { zip, scope } = exportZip(root, buildGraph(root), { ids, withDeps: url.searchParams.get("deps") === "1" });
    const day = new Date().toISOString().slice(0, 10);
    res.writeHead(200, {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="mission-control-${scope}-${day}.zip"`,
      "cache-control": "no-store",
    });
    res.end(zip);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/backups") return send(res, 200, listBackups());

  if (req.method === "POST" && url.pathname === "/api/import/stage") {
    if (req.headers["content-type"] === "application/zip") {
      return send(res, 200, describeStaged(stageZip(await readBuffer(req), url.searchParams.get("name") || "uploaded zip")));
    }
    const { backup } = await readJson(req);
    const found = listBackups().find((b) => b.name === backup);
    if (!found) throw new ItemError(`no backup named ${String(backup)}`);
    return send(res, 200, describeStaged(stageZip(readFileSync(join(backupDir, found.name)), `backup ${found.name}`)));
  }

  if (req.method === "POST" && url.pathname === "/api/import/apply") {
    const { token } = await readJson(req);
    const result = applyImport(root, takeStaged(token), backupDir);
    return send(res, 200, { ...result, backup: toPosix(relative(root, result.backup)) });
  }

  if (url.pathname === "/api/file") {
    const path = url.searchParams.get("path");
    if (req.method === "GET") {
      const found = readItemFile(root, path);
      return found ? send(res, 200, { path, ...found }) : send(res, 404, { error: "not a file the Studio can open" });
    }
    if (req.method === "PUT") {
      const { content, baseHash } = await readJson(req);
      return send(res, 200, saveItemFile(root, path, content, baseHash));
    }
  }

  send(res, 404, { error: "not found" });
}

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
const LAN_HOST = /^(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|[A-Za-z0-9-]+(\.local)?)(:\d+)?$/;

function allowedHost(header: string): boolean {
  if (host === "127.0.0.1") return LOOPBACK_HOST.test(header);
  return LAN_HOST.test(header) || header === host || header.startsWith(`${host}:`);
}

const server = createServer((req, res) => {
  if (!allowedHost(req.headers.host ?? "")) return send(res, 403, { error: "forbidden host" });
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  route(req, res, url).catch((error: unknown) => {
    if (error instanceof ConflictError) return send(res, 409, { error: error.message });
    if (error instanceof ItemError || error instanceof SyntaxError) return send(res, 400, { error: error.message });
    send(res, 500, { error: String((error as Error).message ?? error) });
  });
});

server.listen(port, host, () => {
  const actualPort = (server.address() as AddressInfo).port;
  const shown = host === "0.0.0.0" || host === "127.0.0.1" ? "localhost" : host;
  console.log(`Mission Control Studio: http://${shown}:${actualPort} (bound to ${host})`);
});
