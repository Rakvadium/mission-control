import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { CLI, EDITABLE_DIRS, EDITABLE_EXTS, ROSTER, SUBMIT } from "./graph.ts";

export class ItemError extends Error {}
export class ConflictError extends Error {}

export const ITEM_KINDS = ["rule", "principle", "procedure", "profile", "station", "template"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const READ_ONLY = [ROSTER, CLI, SUBMIT];

export const hash = (content: string): string => createHash("sha1").update(content).digest("hex");
export const toPosix = (p: string): string => p.split(sep).join("/");

function isWritable(root: string, abs: string): boolean {
  return EDITABLE_DIRS.some((dir) => abs.startsWith(join(root, dir) + sep)) || abs === join(root, "AGENTS.md");
}

export function writablePath(root: string, rel: string): string {
  const abs = resolve(root, rel);
  if (!isWritable(root, abs)) throw new ItemError(`refusing to write outside Mission Control's editable files: ${rel}`);
  return abs;
}

export function resolveEditable(root: string, rel: unknown): string | undefined {
  if (typeof rel !== "string" || rel === "") return undefined;
  const abs = resolve(root, rel);
  if (!isWritable(root, abs) || !EDITABLE_EXTS.has(extname(abs)) || !existsSync(abs)) return undefined;
  return isWritable(realpathSync(root), realpathSync(abs)) ? abs : undefined;
}

function resolveReadable(root: string, rel: unknown): { abs: string; editable: boolean } | undefined {
  const abs = resolveEditable(root, rel);
  if (abs) return { abs, editable: true };
  if (typeof rel !== "string") return undefined;
  const readOnly = join(root, rel);
  return READ_ONLY.includes(toPosix(relative(root, readOnly))) && existsSync(readOnly) ? { abs: readOnly, editable: false } : undefined;
}

export function readItemFile(root: string, rel: unknown): { content: string; hash: string; editable: boolean } | undefined {
  const found = resolveReadable(root, rel);
  if (!found) return undefined;
  const current = readFileSync(found.abs, "utf8");
  return { content: current.replace(/\r\n/g, "\n"), hash: hash(current), editable: found.editable };
}

export function saveItemFile(root: string, rel: unknown, content: unknown, baseHash: unknown): { hash: string } {
  const abs = resolveEditable(root, rel);
  if (!abs) throw new ItemError("not an editable Mission Control file");
  if (typeof content !== "string") throw new ItemError("missing content");
  const current = readFileSync(abs, "utf8");
  if (baseHash !== hash(current)) throw new ConflictError("file changed on disk since you opened it");
  const next = current.includes("\r\n") ? content.replace(/\r?\n/g, "\r\n") : content;
  writeFileSync(abs, next);
  return { hash: hash(next) };
}

function locate(root: string, kind: ItemKind, name: string): { target: string; file: string } {
  if (kind === "principle") {
    const target = join(root, "modules", "principles", name);
    return { target, file: join(target, "SKILL.md") };
  }
  const dir = { rule: "flight-rules", procedure: "modules/procedures", profile: "profiles", station: "stations", template: "templates" }[kind];
  const target = join(root, dir, `${name}.md`);
  return { target, file: target };
}

const sentence = (text: string): string => `${text.trim().replace(/\.+$/, "")}.`;
const sentenceCase = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1).replace(/-/g, " ");
const titleCase = (name: string): string => name.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
const fence = (lang: string, body: string): string => `\`\`\`${lang}\n${body}\n\`\`\``;

function skeleton(kind: ItemKind, name: string, title: string, description: string, input: Record<string, unknown>, enforcedBy: string): string {
  switch (kind) {
    case "rule":
      return `# ${title}\n\n${sentence(description)}\n\n${input.nonWaivable === true ? "**Non-Waivable.**\n\n" : ""}**Enforced by:** ${sentence(enforcedBy)}\n`;
    case "principle":
      return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\ndisable-model-invocation: true\n---\n\n# ${title}\n\n`;
    case "procedure":
      return `# ${title}\n\n${description}\n\n## Steps\n\n1. \n`;
    case "profile":
      return `# ${title}\n\n${description}\n\n**Procedure:** \n\n## Stages\n\n| # | Stage | Owner | Gate | On failure |\n|---|---|---|---|---|\n\n## Budgets\n\nThe runner reads this block:\n\n${fence("json", `{ "retryBudget": 3, "gates": ["reproduce", "fix"] }`)}\n`;
    case "station": {
      const text = (key: string, fallback: string): string => (typeof input[key] === "string" ? String(input[key]) : fallback);
      const block = JSON.stringify({ repository: text("repository", ""), path: text("path", ""), baseBranch: text("baseBranch", "main"), env: [], testPaths: [], setup: [], checks: [] }, null, 2);
      return `# ${title}\n\n${description}\n\n**Commissioned:** No.\n\nThe runner reads this block.\n\n${fence("json", block)}\n\n## Commissioning\n\n1. \n`;
    }
    case "template":
      return `# ${title}\n\n${description}\n\n${fence("text", "")}\n`;
  }
}

export function createItem(root: string, input: Record<string, unknown>): { id: string; path: string } {
  const kind = ITEM_KINDS.find((k) => k === input.kind);
  if (!kind) throw new ItemError(`unknown kind "${String(input.kind)}"`);
  let name = String(input.name ?? "").trim().toLowerCase();
  if (kind === "principle" && !name.startsWith("principle-")) name = `principle-${name}`;
  if (!NAME.test(name)) throw new ItemError("names are lowercase words joined by single hyphens, like no-secrets");
  const description = String(input.description ?? "").trim();
  if (!description) throw new ItemError(kind === "rule" ? "a rule needs its rule text" : "a description is required");
  const enforcedBy = String(input.enforcedBy ?? "").trim();
  if (kind === "rule" && !enforcedBy) throw new ItemError("a Flight Rule must say what enforces it");
  const fallback = kind === "principle" ? titleCase(name.replace(/^principle-/, "")) : kind === "station" ? name : sentenceCase(name);
  const title = String(input.title ?? "").trim() || fallback;

  const { target, file } = locate(root, kind, name);
  if (existsSync(target)) throw new ItemError(`${toPosix(relative(root, target))} already exists`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, skeleton(kind, name, title, description, input, enforcedBy));
  return { id: `${kind}:${name}`, path: toPosix(relative(root, file)) };
}

export function deleteItem(root: string, id: unknown, trashDir: string): { trashed: string } {
  const [prefix = "", name = ""] = String(id).split(":");
  const kind = ITEM_KINDS.find((k) => k === prefix);
  if (!kind || !NAME.test(name)) throw new ItemError(`the Studio can't delete "${String(id)}"`);
  const { target } = locate(root, kind, name);
  if (!existsSync(target)) throw new ItemError(`${toPosix(relative(root, target))} does not exist`);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const trashed = join(trashDir, `${stamp}-${kind}-${basename(target)}`);
  mkdirSync(trashDir, { recursive: true });
  renameSync(target, trashed);
  return { trashed: toPosix(relative(root, trashed)) };
}
