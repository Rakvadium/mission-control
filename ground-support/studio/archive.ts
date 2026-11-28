import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { EDITABLE_DIRS, type Graph } from "./graph.ts";
import { ItemError, toPosix, writablePath } from "./items.ts";
import { readZip, writeZip, type ZipEntry } from "./zip.ts";

export const MANIFEST = "mission-control-studio.json";
const IGNORED = new Set(["node_modules", ".DS_Store", ".git"]);
const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
const AGENTS = "file:AGENTS.md";

export type Scope = "full" | "selection";
export type Staged = { readonly source: string; readonly scope: Scope; readonly files: Map<string, Buffer> };
export type PlanItem = { readonly id: string; readonly status: "added" | "changed" | "deleted" | "unchanged"; readonly files: number };
export type Selection = { readonly ids?: readonly string[] | undefined; readonly withDeps?: boolean | undefined };

const ITEM_PATTERNS: readonly [RegExp, string][] = [
  [/^flight-rules\/([^/]+)\.md$/, "rule"],
  [/^modules\/principles\/([^/]+)\/./, "principle"],
  [/^modules\/procedures\/([^/]+)\.md$/, "procedure"],
  [/^profiles\/([^/]+)\.md$/, "profile"],
  [/^stations\/([^/]+)\.md$/, "station"],
  [/^templates\/([^/]+)\.md$/, "template"],
];

export function itemOf(rel: string): string | undefined {
  if (rel === "AGENTS.md") return AGENTS;
  for (const [re, kind] of ITEM_PATTERNS) {
    const name = re.exec(rel)?.[1];
    if (name) return `${kind}:${name}`;
  }
  return undefined;
}

function collect(root: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && itemOf(toPosix(relative(root, full)))) files.set(toPosix(relative(root, full)), readFileSync(full));
    }
  };
  for (const dir of EDITABLE_DIRS) walk(join(root, dir));
  if (existsSync(join(root, "AGENTS.md"))) files.set("AGENTS.md", readFileSync(join(root, "AGENTS.md")));
  return files;
}

function closure(graph: Graph, ids: readonly string[], withDeps: boolean): { picked: Set<string>; roots: Set<string> } {
  const known = new Set(graph.nodes.map((n) => n.id));
  const picked = new Set(ids.filter((id) => known.has(id)));
  const roots = new Set(picked);
  const queue = withDeps ? [...picked] : [];
  while (queue.length > 0) {
    const id = queue.pop();
    for (const e of graph.edges) {
      if (e.source === id && !picked.has(e.target)) {
        picked.add(e.target);
        queue.push(e.target);
      }
    }
  }
  return { picked, roots };
}

function selectedFiles(root: string, graph: Graph, picked: Set<string>): Map<string, Buffer> {
  const items = new Set(graph.nodes.filter((n) => picked.has(n.id) && n.path).map((n) => itemOf(n.path ?? "")));
  return new Map([...collect(root)].filter(([rel]) => items.has(itemOf(rel))));
}

export function previewExport(root: string, graph: Graph, { ids, withDeps }: Selection): { scope: Scope; items: { id: string; dependency: boolean }[]; files: number } {
  if (!ids?.length) return { scope: "full", items: graph.nodes.map((n) => ({ id: n.id, dependency: false })), files: collect(root).size };
  const { picked, roots } = closure(graph, ids, withDeps === true);
  return { scope: "selection", items: [...picked].map((id) => ({ id, dependency: !roots.has(id) })), files: selectedFiles(root, graph, picked).size };
}

function zipOf(files: Map<string, Buffer>, scope: Scope, items?: string[]): Buffer {
  const manifest = { format: 1, scope, exportedAt: new Date().toISOString(), items };
  const entries: ZipEntry[] = [{ name: MANIFEST, data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) }];
  for (const [name, data] of [...files].sort(([a], [b]) => a.localeCompare(b))) entries.push({ name, data });
  return writeZip(entries);
}

export function exportZip(root: string, graph: Graph, { ids, withDeps }: Selection): { zip: Buffer; scope: Scope } {
  if (!ids?.length) return { zip: zipOf(collect(root), "full"), scope: "full" };
  const { picked } = closure(graph, ids, withDeps === true);
  return { zip: zipOf(selectedFiles(root, graph, picked), "selection", [...picked].sort()), scope: "selection" };
}

function safeRel(rel: string): boolean {
  if (!rel || rel.includes("\\") || rel.includes(":") || rel.startsWith("/")) return false;
  return rel.split("/").every((seg) => seg && seg !== "." && seg !== ".." && !IGNORED.has(seg));
}

function prefixOf(name: string): string | undefined {
  let at = 0;
  for (;;) {
    if (itemOf(name.slice(at))) return name.slice(0, at);
    const slash = name.indexOf("/", at);
    if (slash === -1) return undefined;
    at = slash + 1;
  }
}

export function stageZip(buffer: Buffer, source: string): Staged {
  if (buffer.length > MAX_SOURCE_BYTES) throw new ItemError("that archive is over 50 MB");
  let entries;
  try {
    entries = readZip(buffer);
  } catch (error) {
    throw new ItemError(`couldn't read the zip: ${(error as Error).message}`);
  }
  const names = entries.map((e) => e.name);
  const manifestName = names.filter((n) => n === MANIFEST || n.endsWith(`/${MANIFEST}`)).sort((a, b) => a.length - b.length)[0];
  const prefix = manifestName !== undefined
    ? manifestName.slice(0, -MANIFEST.length)
    : names.map(prefixOf).filter((p) => p !== undefined).sort((a, b) => a.length - b.length)[0];
  if (prefix === undefined) throw new ItemError("that zip holds no Mission Control files");

  let scope: unknown = "full";
  const files = new Map<string, Buffer>();
  for (const { name, data } of entries) {
    if (!name.startsWith(prefix)) continue;
    const rel = name.slice(prefix.length);
    if (rel === MANIFEST) {
      try {
        scope = (JSON.parse(data.toString("utf8")) as { scope?: unknown }).scope;
      } catch {
        throw new ItemError("the archive's manifest isn't valid JSON");
      }
      continue;
    }
    if (!safeRel(rel)) {
      if (rel.split("/").some((seg) => IGNORED.has(seg))) continue;
      throw new ItemError(`refusing unsafe path in archive: ${name}`);
    }
    if (itemOf(rel)) files.set(rel, data);
  }
  if (scope !== "full" && scope !== "selection") throw new ItemError(`unknown archive scope "${String(scope)}"`);
  if (files.size === 0) throw new ItemError("that archive contains no Mission Control files");
  return { source, scope, files };
}

const isText = (buf: Buffer): boolean => !buf.subarray(0, 8000).includes(0);
const sameContent = (a: Buffer, b: Buffer): boolean =>
  a.equals(b) || (isText(a) && isText(b) && a.toString("utf8").replace(/\r\n/g, "\n") === b.toString("utf8").replace(/\r\n/g, "\n"));

function byItem(files: Map<string, Buffer>): Map<string, Map<string, Buffer>> {
  const items = new Map<string, Map<string, Buffer>>();
  for (const [rel, data] of files) {
    const id = itemOf(rel) ?? "";
    const group = items.get(id) ?? new Map<string, Buffer>();
    items.set(id, group.set(rel, data));
  }
  return items;
}

export function planImport(root: string, staged: Staged): PlanItem[] {
  const current = byItem(collect(root));
  const incoming = byItem(staged.files);
  const items: PlanItem[] = [];
  for (const [id, files] of incoming) {
    const have = current.get(id);
    if (!have) {
      items.push({ id, status: "added", files: files.size });
      continue;
    }
    const differs = [...files].some(([rel, data]) => {
      const mine = have.get(rel);
      return !mine || !sameContent(mine, data);
    });
    const extra = staged.scope === "full" && [...have.keys()].some((rel) => !files.has(rel));
    items.push({ id, status: differs || extra ? "changed" : "unchanged", files: files.size });
  }
  if (staged.scope === "full") {
    for (const [id, files] of current) if (!incoming.has(id) && id !== AGENTS) items.push({ id, status: "deleted", files: files.size });
  }
  return items.sort((a, b) => a.id.localeCompare(b.id));
}

function removeEmptyDirs(root: string, dir: string): void {
  const keep = new Set([...EDITABLE_DIRS, "modules/principles", "modules/procedures"].map((d) => join(root, d)));
  while (dir.startsWith(root + sep) && !keep.has(dir) && existsSync(dir) && readdirSync(dir).length === 0) {
    rmdirSync(dir);
    dir = dirname(dir);
  }
}

export function applyImport(root: string, staged: Staged, backupDir: string): { backup: string; written: number; deleted: number; plan: PlanItem[] } {
  const plan = planImport(root, staged);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  mkdirSync(backupDir, { recursive: true });
  const backup = join(backupDir, `${stamp}-before-import.zip`);
  writeFileSync(backup, zipOf(collect(root), "full"));

  const current = byItem(collect(root));
  const incoming = byItem(staged.files);
  let written = 0;
  let deleted = 0;
  for (const { id, status } of plan) {
    if (status === "unchanged") continue;
    const have = current.get(id) ?? new Map<string, Buffer>();
    const want = incoming.get(id) ?? new Map<string, Buffer>();
    if (staged.scope === "full") {
      for (const rel of have.keys()) {
        if (want.has(rel)) continue;
        const abs = writablePath(root, rel);
        rmSync(abs);
        removeEmptyDirs(root, dirname(abs));
        deleted++;
      }
    }
    for (const [rel, data] of want) {
      const mine = have.get(rel);
      if (mine && sameContent(mine, data)) continue;
      const abs = writablePath(root, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, data);
      written++;
    }
  }
  return { backup, written, deleted, plan };
}

const staging = new Map<string, Staged & { at: number }>();

export function stash(staged: Staged): string {
  for (const [token, entry] of staging) if (Date.now() - entry.at > 15 * 60_000) staging.delete(token);
  const token = randomUUID();
  staging.set(token, { ...staged, at: Date.now() });
  return token;
}

export function takeStaged(token: unknown): Staged {
  const staged = typeof token === "string" ? staging.get(token) : undefined;
  if (!staged) throw new ItemError("that preview expired; preview the import again");
  staging.delete(token as string);
  return staged;
}
