import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  truncateSync,
  writeFileSync,
  writeSync,
} from "node:fs";

export type LogPaths = { readonly log: string; readonly anchor: string; readonly lock: string };

export type LogEntry = {
  readonly seq: number;
  readonly at: string;
  readonly missionId: string;
  readonly kind: string;
  readonly data: unknown;
  readonly prev: string;
  readonly hash: string;
};

type Anchor = { readonly seq: number; readonly hash: string };

export class LogTampered extends Error {}

const GENESIS = "0".repeat(64);
const LOCK_TIMEOUT_MS = 10_000;

export function appendEntry(paths: LogPaths, missionId: string, kind: string, data: unknown): LogEntry {
  return withLock(paths.lock, () => {
    const entries = reconcile(paths);
    const last = entries.at(-1);
    const prev = last?.hash ?? GENESIS;
    const body = JSON.stringify({ seq: (last?.seq ?? 0) + 1, at: new Date().toISOString(), missionId, kind, data, prev });
    const hash = digest(prev, body);
    const fd = openSync(paths.log, "a");
    try {
      writeSync(fd, `${hash} ${body}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const entry = { ...(JSON.parse(body) as Omit<LogEntry, "hash">), hash };
    writeAnchor(paths.anchor, { seq: entry.seq, hash });
    return entry;
  });
}

export function readLog(paths: LogPaths): LogEntry[] {
  const { entries } = parse(paths.log);
  const anchor = readAnchor(paths.anchor);
  check(entries, anchor);
  return entries;
}

function reconcile(paths: LogPaths): LogEntry[] {
  const { entries, tornBytes } = parse(paths.log);
  const anchor = readAnchor(paths.anchor);
  const state = check(entries, anchor);
  if (tornBytes > 0) {
    truncateSync(paths.log, readFileSync(paths.log).length - tornBytes);
  }
  const last = entries.at(-1);
  if (state === "anchor-behind" && last !== undefined) {
    writeAnchor(paths.anchor, { seq: last.seq, hash: last.hash });
  }
  return entries;
}

function check(entries: readonly LogEntry[], anchor: Anchor): "in-step" | "anchor-behind" {
  const last = entries.at(-1);
  const lastSeq = last?.seq ?? 0;
  const lastHash = last?.hash ?? GENESIS;
  if (anchor.seq === lastSeq && anchor.hash === lastHash) {
    return "in-step";
  }
  if (last !== undefined && anchor.seq === lastSeq - 1 && anchor.hash === last.prev) {
    return "anchor-behind";
  }
  throw new LogTampered(`log ends at entry ${lastSeq}, but the anchor records entry ${anchor.seq}`);
}

function parse(path: string): { entries: LogEntry[]; tornBytes: number } {
  if (!existsSync(path)) {
    return { entries: [], tornBytes: 0 };
  }
  const text = readFileSync(path, "utf8");
  const complete = text.slice(0, text.lastIndexOf("\n") + 1);
  const entries: LogEntry[] = [];
  let prev = GENESIS;
  for (const [index, line] of complete.split("\n").filter(Boolean).entries()) {
    const space = line.indexOf(" ");
    const hash = line.slice(0, space);
    const body = line.slice(space + 1);
    const parsed = JSON.parse(body) as Omit<LogEntry, "hash">;
    if (parsed.prev !== prev || parsed.seq !== index + 1 || digest(prev, body) !== hash) {
      throw new LogTampered(`entry ${index + 1} does not match the chain`);
    }
    entries.push({ ...parsed, hash });
    prev = hash;
  }
  return { entries, tornBytes: Buffer.byteLength(text) - Buffer.byteLength(complete) };
}

function readAnchor(path: string): Anchor {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Anchor) : { seq: 0, hash: GENESIS };
}

function writeAnchor(path: string, anchor: Anchor): void {
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, JSON.stringify(anchor));
  renameSync(temporary, path);
}

function digest(prev: string, body: string): string {
  return createHash("sha256").update(prev).update(body).digest("hex");
}

function withLock<T>(path: string, work: () => T): T {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      writeFileSync(path, String(process.pid), { flag: "wx" });
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const beingDeleted = process.platform === "win32" && (code === "EPERM" || code === "EACCES");
      if (code !== "EEXIST" && !beingDeleted) {
        throw error;
      }
      if (code === "EEXIST" && holderIsGone(path)) {
        rmSync(path, { force: true });
        continue;
      }
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for ${path}`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    return work();
  } finally {
    rmSync(path, { force: true });
  }
}

function holderIsGone(path: string): boolean {
  let pid: number;
  try {
    pid = Number(readFileSync(path, "utf8"));
  } catch {
    return false;
  }
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}
