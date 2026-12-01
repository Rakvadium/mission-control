import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";

export type NodeKind = "role" | "step" | "command" | "profile" | "procedure" | "rule" | "principle" | "station" | "template";
export type EdgeKind = "involves" | "runs" | "flies" | "follows" | "applies" | "targets" | "uses";

export type GraphNode = {
  readonly id: string;
  readonly kind: NodeKind;
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly path: string | null;
  readonly line: number;
  readonly order: number;
  readonly files: string[];
  readonly meta: Record<string, string | boolean>;
};

export type Occurrence = { readonly file: string; readonly line: number; readonly text: string };

export type GraphEdge = {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly kind: EdgeKind;
  readonly occurrences: Occurrence[];
};

export type Problem = {
  readonly kind: "broken-link" | "dangling" | "name-mismatch";
  readonly node: string;
  readonly file: string;
  readonly line: number;
  readonly text: string;
  readonly target: string;
};

export type Graph = { readonly nodes: GraphNode[]; readonly edges: GraphEdge[]; readonly problems: Problem[] };

export const EDITABLE_DIRS = ["flight-rules", "modules", "profiles", "stations", "templates"];
export const EDITABLE_EXTS = new Set([".md", ".txt", ".json"]);
export const ROSTER = "ground-support/crew-roster.json";
export const CLI = "ground-support/runner/cli.ts";
export const SUBMIT = "ground-support/runner/submit.ts";

const EDGE_KIND: Partial<Record<NodeKind, EdgeKind>> = {
  role: "involves",
  command: "runs",
  profile: "flies",
  procedure: "flies",
  rule: "follows",
  principle: "applies",
  station: "targets",
  template: "uses",
};

const FILE_KINDS: readonly { kind: NodeKind; dir: string }[] = [
  { kind: "rule", dir: "flight-rules" },
  { kind: "procedure", dir: "modules/procedures" },
  { kind: "profile", dir: "profiles" },
  { kind: "station", dir: "stations" },
  { kind: "template", dir: "templates" },
];

const PATH_PATTERNS: readonly { re: RegExp; explicit: boolean }[] = [
  { re: /\]\(([^)\s]+)\)/g, explicit: true },
  { re: /`([^`\s]*\/[^`\s]*|[\w.-]+\.(?:md|txt|ts|json))`/g, explicit: false },
  { re: /(?<![\w./-])((?:flight-rules|modules|profiles|stations|templates)\/[\w./-]*[\w-])/g, explicit: false },
];

const toPosix = (p: string): string => p.split(sep).join("/");
const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const linkText = (s: string): string => s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");

export function frontmatter(raw: string): Record<string, string> {
  const lines = raw.split(/\r?\n/);
  if (lines[0] !== "---") return {};
  const end = lines.indexOf("---", 1);
  if (end === -1) return {};
  const fields: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    const match = /^([\w-]+):\s*(.*)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) fields[match[1]] = match[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return fields;
}

export function firstParagraph(raw: string): string {
  const lines = raw.split(/\r?\n/);
  const heading = lines.findIndex((l) => /^#\s/.test(l));
  const out: string[] = [];
  for (const line of lines.slice(heading + 1)) {
    if (line.trim() === "") {
      if (out.length > 0) break;
      continue;
    }
    if (/^(#|```|\||---)/.test(line)) break;
    out.push(line.trim());
  }
  return linkText(out.join(" "));
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (EDITABLE_EXTS.has(extname(entry.name))) out.push(full);
  }
  return out;
}

function slugPattern(name: string): string {
  const n = escapeRegex(name);
  return name.includes("-") ? `(?<![\\w./-])${n}(?![\\w-])` : `\`${n}\``;
}

const lineOf = (raw: string, index: number): number => raw.slice(0, index).split("\n").length;

type Source = { owner: string; file: string; abs: string; lines: { text: string; line: number }[] };
type Matcher = { id: string; res: RegExp[]; masks: boolean };

export function buildGraph(root: string): Graph {
  const rel = (abs: string): string => toPosix(relative(root, abs));
  const nodes = new Map<string, GraphNode>();
  const sources: Source[] = [];
  const add = (node: GraphNode): void => {
    nodes.set(node.id, node);
  };
  const fileSource = (owner: string, file: string): Source => {
    const abs = join(root, file);
    const lines = readFileSync(abs, "utf8").split(/\r?\n/).map((text, i) => ({ text, line: i + 1 }));
    return { owner, file, abs, lines };
  };

  add({
    id: "role:flight-director",
    kind: "role",
    name: "flight-director",
    label: "Flight Director",
    description: "The human. Makes every judgment Go/No-Go call and answers both Built-in Holds.",
    path: null,
    line: 0,
    order: 0,
    files: [],
    meta: {},
  });
  const rosterFile = join(root, ROSTER);
  if (existsSync(rosterFile)) {
    const raw = readFileSync(rosterFile, "utf8");
    const roster = JSON.parse(raw) as Record<string, Record<string, string>>;
    Object.entries(roster).forEach(([key, assignment], i) => {
      const meta = { provider: assignment.provider ?? "", harness: assignment.harness ?? "", model: assignment.model ?? "" };
      const roleFile = `modules/roles/${key}.md`;
      const files = existsSync(join(root, roleFile)) ? [ROSTER, roleFile] : [ROSTER];
      add({
        id: `role:${key}`,
        kind: "role",
        name: key,
        label: key === "capcom" ? "CAPCOM" : key[0]?.toUpperCase() + key.slice(1),
        description: `${meta.provider} · ${meta.harness} · ${meta.model}`,
        path: ROSTER,
        line: lineOf(raw, raw.indexOf(`"${key}"`)),
        order: i + 1,
        files,
        meta,
      });
      if (files.includes(roleFile)) sources.push(fileSource(`role:${key}`, roleFile));
    });
  }

  const agentsFile = join(root, "AGENTS.md");
  if (existsSync(agentsFile)) {
    const lines = readFileSync(agentsFile, "utf8").split(/\r?\n/);
    const start = lines.findIndex((l) => l.trim() === "## CAPCOM");
    const end = start === -1 ? -1 : lines.findIndex((l, i) => i > start && l.startsWith("## "));
    const section = start === -1 ? [] : lines.slice(start + 1, end === -1 ? lines.length : end).map((text, i) => ({ text, line: start + i + 2 }));
    const starts = section.flatMap((entry, i) => (/^\d+\.\s+\*\*/.test(entry.text) ? [i] : []));
    starts.forEach((at, k) => {
      const body = section.slice(at, starts[k + 1] ?? section.length);
      const first = body[0];
      const match = first && /^(\d+)\.\s+\*\*(.+?)\*\*\s*(.*)$/.exec(first.text);
      if (!first || !match?.[1] || !match[2]) return;
      const id = `step:${match[1]}`;
      add({
        id,
        kind: "step",
        name: match[1],
        label: match[2].replace(/\.$/, ""),
        description: linkText([match[3] ?? "", ...body.slice(1).map((b) => b.text.trim())].join(" ").trim()),
        path: "AGENTS.md",
        line: first.line,
        order: Number(match[1]),
        files: ["AGENTS.md"],
        meta: {},
      });
      sources.push({ owner: id, file: "AGENTS.md", abs: agentsFile, lines: body });
    });
  }

  const cliFile = join(root, CLI);
  if (existsSync(cliFile)) {
    const raw = readFileSync(cliFile, "utf8");
    const usage = /const USAGE = `([\s\S]*?)`/.exec(raw);
    if (usage?.[1] !== undefined) {
      const startLine = lineOf(raw, usage.index + usage[0].indexOf(usage[1]));
      usage[1].split(/\r?\n/).forEach((text, i) => {
        const verb = /^\s*mc ([a-z][\w-]*)/.exec(text)?.[1];
        if (!verb || nodes.has(`command:${verb}`)) return;
        add({
          id: `command:${verb}`,
          kind: "command",
          name: verb,
          label: `mc ${verb}`,
          description: text.trim(),
          path: CLI,
          line: startLine + i,
          order: i,
          files: [CLI],
          meta: {},
        });
      });
    }
  }
  if (existsSync(join(root, SUBMIT))) {
    add({
      id: "command:submit.ts",
      kind: "command",
      name: "submit.ts",
      label: "submit.ts",
      description: "The Crew's only runner command: node ground-support/runner/submit.ts <mission-id>, which runs mc submit.",
      path: SUBMIT,
      line: 1,
      order: 1000,
      files: [SUBMIT],
      meta: {},
    });
  }

  for (const { kind, dir } of FILE_KINDS) {
    const abs = join(root, dir);
    if (!existsSync(abs)) continue;
    for (const file of readdirSync(abs).filter((f) => f.endsWith(".md")).sort()) {
      const path = `${dir}/${file}`;
      const name = file.slice(0, -3);
      const raw = readFileSync(join(abs, file), "utf8");
      const heading = /^#\s+(.+)$/m.exec(raw)?.[1]?.trim() ?? name;
      const meta: Record<string, string | boolean> = { title: heading };
      if (kind === "rule") {
        meta.nonWaivable = /^\*\*Non-Waivable\.\*\*/m.test(raw);
        meta.enforcedBy = linkText(/\*\*Enforced by:\*\*\s*(.*)/.exec(raw)?.[1]?.trim() ?? "");
      }
      if (kind === "station") {
        meta.commissioned = /\*\*Commissioned:\*\*\s*Yes/i.test(raw);
        const block = /```json\r?\n([\s\S]*?)\r?\n```/.exec(raw)?.[1];
        let sim = false;
        try {
          sim = block !== undefined && (JSON.parse(block) as { sim?: unknown }).sim === true;
        } catch {
          sim = false;
        }
        meta.sim = sim;
      }
      const id = `${kind}:${name}`;
      add({
        id,
        kind,
        name,
        label: kind === "rule" || kind === "template" ? heading : name,
        description: firstParagraph(raw),
        path,
        line: 1,
        order: 0,
        files: [path],
        meta,
      });
      sources.push(fileSource(id, path));
    }
  }

  const principlesDir = join(root, "modules", "principles");
  if (existsSync(principlesDir)) {
    for (const entry of readdirSync(principlesDir, { withFileTypes: true })) {
      const skill = join(principlesDir, entry.name, "SKILL.md");
      if (!entry.isDirectory() || !existsSync(skill)) continue;
      const meta = frontmatter(readFileSync(skill, "utf8"));
      const id = `principle:${entry.name}`;
      const files = walk(join(principlesDir, entry.name)).map(rel).sort();
      add({
        id,
        kind: "principle",
        name: entry.name,
        label: entry.name.replace(/^principle-/, ""),
        description: meta.description ?? "",
        path: rel(skill),
        line: 1,
        order: 0,
        files,
        meta,
      });
      for (const file of files.filter((f) => f.endsWith(".md"))) sources.push(fileSource(id, file));
    }
  }

  const byPath = new Map<string, string>();
  for (const node of nodes.values()) {
    if (node.kind === "role" || node.kind === "step" || !node.path || node.path === CLI) continue;
    byPath.set(node.path, node.id);
    if (node.kind === "principle") byPath.set(node.path.replace(/\/SKILL\.md$/, ""), node.id);
  }
  const targetsOf = (abs: string): string[] => {
    const r = rel(abs);
    const direct = byPath.get(r);
    if (direct) return [direct];
    if (!statSync(abs).isDirectory() || !EDITABLE_DIRS.some((d) => r === d || r.startsWith(`${d}/`))) return [];
    return [...nodes.values()].filter((n) => n.path?.startsWith(`${r}/`)).map((n) => n.id);
  };

  const matchers: Matcher[] = [];
  for (const node of nodes.values()) {
    const slug = slugPattern(node.name);
    if (node.kind === "procedure") matchers.unshift({ id: node.id, res: [new RegExp(`${slug}[ -]procedure\\b`, "gi")], masks: true });
    if (node.kind === "profile" || node.kind === "principle") matchers.push({ id: node.id, res: [new RegExp(slug, "g")], masks: false });
    if (node.kind === "rule") {
      matchers.push({ id: node.id, res: [new RegExp(slug, "g"), new RegExp(`\\b${escapeRegex(node.label)}\\b`, "g")], masks: false });
    }
    if (node.kind === "station") {
      const res = [new RegExp(slug, "g")];
      if (node.meta.sim === true) res.push(/\bSim Station\b/g);
      matchers.push({ id: node.id, res, masks: false });
    }
    if (node.kind === "template") {
      matchers.push({ id: node.id, res: [new RegExp(slug, "g"), new RegExp(`\\b${escapeRegex(node.label)}\\b`, "gi")], masks: false });
    }
    if (node.kind === "command") {
      const re = node.name === "submit.ts" ? /(?<![\w.-])submit\.ts(?![\w-])/g : new RegExp(`\\bmc ${escapeRegex(node.name)}(?![\\w-])`, "g");
      matchers.push({ id: node.id, res: [re], masks: false });
    }
    if (node.kind === "role") matchers.push({ id: node.id, res: [new RegExp(`\\b${escapeRegex(node.label)}\\b(?! Roster)`, "g")], masks: false });
  }
  const knowsCommands = [...nodes.values()].some((n) => n.kind === "command");

  const edges = new Map<string, GraphEdge>();
  const problems: Problem[] = [];
  const addEdge = (source: string, target: string, occurrence: Occurrence): void => {
    const kind = EDGE_KIND[nodes.get(target)?.kind ?? "step"];
    if (source === target || !kind) return;
    const key = `${source}->${target}`;
    const edge = edges.get(key) ?? { id: key, source, target, kind, occurrences: [] };
    edges.set(key, edge);
    const last = edge.occurrences.at(-1);
    if (last?.file !== occurrence.file || last.line !== occurrence.line) edge.occurrences.push(occurrence);
  };

  for (const { owner, file, abs, lines } of sources) {
    for (const { text, line } of lines) {
      const occurrence = { file, line, text: text.trim().slice(0, 240) };
      let rest = text;
      const mask = (match: RegExpMatchArray): void => {
        const at = match.index ?? 0;
        rest = rest.slice(0, at) + " ".repeat(match[0].length) + rest.slice(at + match[0].length);
      };

      for (const { re, explicit } of PATH_PATTERNS) {
        for (const match of rest.matchAll(re)) {
          const raw = (match[1] ?? "").split("#")[0] ?? "";
          if (!/[./]/.test(raw) || /^[a-z]+:/i.test(raw) || /^[~/<]/.test(raw) || raw.includes("<")) continue;
          const resolved = [resolve(dirname(abs), raw), resolve(root, raw)].find((c) => c.startsWith(root + sep) && existsSync(c));
          if (resolved) {
            for (const target of targetsOf(resolved)) addEdge(owner, target, occurrence);
          } else if (explicit) {
            problems.push({ kind: "broken-link", node: owner, ...occurrence, target: raw });
          } else if (EDITABLE_DIRS.some((d) => raw.startsWith(`${d}/`))) {
            problems.push({ kind: "dangling", node: owner, ...occurrence, target: raw });
          } else {
            continue;
          }
          mask(match);
        }
      }

      if (knowsCommands) {
        for (const match of rest.matchAll(/`mc ([a-z][\w-]*)/g)) {
          if (!nodes.has(`command:${match[1]}`)) problems.push({ kind: "dangling", node: owner, ...occurrence, target: `mc ${match[1]}` });
        }
      }

      for (const { id, res, masks } of matchers) {
        let hit = false;
        for (const re of res) {
          for (const match of rest.matchAll(re)) {
            hit = true;
            if (masks) mask(match);
          }
        }
        if (hit) addEdge(owner, id, occurrence);
      }
    }
  }

  for (const node of nodes.values()) {
    if (node.kind === "principle" && node.meta.name !== node.name) {
      problems.push({
        kind: "name-mismatch",
        node: node.id,
        file: node.path ?? "",
        line: 1,
        text: `frontmatter name "${String(node.meta.name ?? "")}" does not match folder "${node.name}"`,
        target: node.name,
      });
    }
  }

  return { nodes: [...nodes.values()], edges: [...edges.values()], problems };
}
