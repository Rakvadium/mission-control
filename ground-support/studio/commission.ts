import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { type Argv, jsonBlock, readStation } from "../runner/catalog.ts";
import { runCheck } from "../runner/run-check.ts";
import { createItem, ItemError, NAME, writablePath } from "./items.ts";

export type ChecklistItem = { readonly id: string; readonly label: string; readonly ok: boolean; readonly detail: string; readonly fix: string };
export type GithubRepo = { readonly repository: string; readonly station: string; readonly path: string; readonly description: string; readonly visibility: string };
export type Commissioning =
  | { readonly commissioned: true; readonly on: string; readonly checklist: readonly ChecklistItem[] }
  | { readonly commissioned: false; readonly error: string; readonly failing: readonly ChecklistItem[]; readonly checklist: readonly ChecklistItem[] };
type Env = Readonly<Record<string, string>>;
type Ran = { readonly ok: boolean; readonly out: string; readonly err: string };

const TIMEOUT_MS = 30_000;
const CLONE_TIMEOUT_MS = 300_000;
const REPOSITORY = /^[A-Za-z0-9][\w.-]*\/(?!\.{1,2}$)[\w.-]+$/;
const COMMISSIONED_LINE = /^\*\*Commissioned:\*\*.*$/m;

async function run(argv: Argv, cwd: string, env: Env, timeoutMs = TIMEOUT_MS): Promise<Ran> {
  const result = await runCheck({ name: argv[0], argv, cwd, env: { ...env, GIT_TERMINAL_PROMPT: "0" }, timeoutMs, outputCapBytes: 256 * 1024 });
  if (result.outcome === "not-started") return { ok: false, out: "", err: result.reason };
  if (result.outcome === "timed-out") return { ok: false, out: "", err: `${argv[0]} timed out after ${timeoutMs / 1000}s` };
  return { ok: result.outcome === "passed", out: result.output.stdout.trim(), err: result.output.stderr.trim() };
}

export function remoteRepository(url: string): string | undefined {
  return /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/*$/i.exec(url.trim())?.[1];
}

const firstLine = (text: string): string => text.split(/\r?\n/).find((line) => line.trim() !== "")?.trim() ?? "";

function entryFields(root: string, name: string): { path: string; repository: string; base: string } {
  let raw: Record<string, unknown> = {};
  try {
    const block: unknown = jsonBlock(join(root, "stations", `${name}.md`));
    if (block !== null && typeof block === "object") raw = block as Record<string, unknown>;
  } catch {}
  const text = (key: string): string => (typeof raw[key] === "string" ? String(raw[key]) : "");
  return { path: text("path"), repository: text("repository"), base: text("baseBranch") };
}

async function localProblem(path: string, env: Env): Promise<string | undefined> {
  if (path === "") return "the Catalog entry names no local path";
  if (!existsSync(path)) return `${path} does not exist`;
  const inside = await run(["git", "rev-parse", "--is-inside-work-tree"], path, env);
  return inside.ok && inside.out === "true" ? undefined : `${path} is not a git working tree`;
}

export type CatalogCommand = { readonly name: string; readonly argv: readonly string[]; readonly timeoutMs: number };
export type CatalogCheck = CatalogCommand & { readonly cases?: readonly string[] | null | undefined };
export type CatalogUpdate = {
  readonly env: readonly string[];
  readonly testPaths: readonly string[];
  readonly setup: readonly CatalogCommand[];
  readonly checks: readonly CatalogCheck[];
};

const JSON_FENCE = /(```json\r?\n)([\s\S]*?)(\r?\n```)/;

export function mergeCatalogUpdate(markdown: string, update: CatalogUpdate): string {
  const match = JSON_FENCE.exec(markdown);
  if (match === null) throw new ItemError("Catalog entry has no ```json block");
  const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
  const current = JSON.parse(match[2]!) as Record<string, unknown>;
  const checks = update.checks.map((c) => ({
    name: c.name,
    argv: [...c.argv],
    timeoutMs: c.timeoutMs,
    ...(Array.isArray(c.cases) && c.cases.length > 0 ? { cases: [...c.cases] } : {}),
  }));
  const setup = update.setup.map((s) => ({ name: s.name, argv: [...s.argv], timeoutMs: s.timeoutMs }));
  const next: Record<string, unknown> = {
    ...current,
    env: [...update.env],
    testPaths: [...update.testPaths],
    setup,
    checks,
  };
  const formatted = JSON.stringify(next, null, 2).replace(/\n/g, eol);
  return `${markdown.slice(0, match.index)}${match[1]}${formatted}${match[3]}${markdown.slice(match.index + match[0].length)}`;
}

export async function inspectStation(root: string, name: string, env: Env): Promise<ChecklistItem[]> {
  if (!NAME.test(name) || !existsSync(join(root, "stations", `${name}.md`))) throw new ItemError(`the Station Catalog has no entry named ${name}`);
  const { path, repository, base } = entryFields(root, name);
  const problem = await localProblem(path, env);
  if (problem === undefined) {
    await run(["git", "fetch", "--quiet", "origin"], path, env, 15_000);
  }
  const needsClone = problem === undefined ? undefined : `needs the local clone first: ${problem}`;
  const needsBase = base === "" ? "the Catalog entry names no baseBranch" : needsClone;
  return Promise.all([
    repositoryCheck(path, repository, problem, env),
    baseBranchCheck(path, base, needsBase, env),
    protectionCheck(repository, base, env),
    workflowCheck(path, base, needsBase, env),
    secretScanCheck(path, needsClone, env),
    verifySkillCheck(path, name, base, needsClone, env),
    catalogCheck(root, name),
  ]);
}

async function repositoryCheck(path: string, repository: string, problem: string | undefined, env: Env): Promise<ChecklistItem> {
  const item = (ok: boolean, detail: string): ChecklistItem => ({
    id: "repository",
    label: "Local clone with a matching origin",
    ok,
    detail,
    fix: `Clone github.com/${repository || "<owner>/<name>"} to the entry's path, or point \`path\` at an existing clone whose origin is that repository.`,
  });
  if (problem !== undefined) return item(false, problem);
  const origin = await run(["git", "config", "--get", "remote.origin.url"], path, env);
  if (!origin.ok) return item(false, `${path} has no origin remote`);
  const found = remoteRepository(origin.out);
  if (found === undefined) return item(false, `origin is ${origin.out}, which is not a GitHub repository`);
  if (found.toLowerCase() !== repository.toLowerCase()) return item(false, `origin is ${found}, but the Catalog entry says ${repository || "nothing"}`);
  return item(true, `${path} has origin ${origin.out}`);
}

async function baseBranchCheck(path: string, base: string, blocked: string | undefined, env: Env): Promise<ChecklistItem> {
  const item = (ok: boolean, detail: string): ChecklistItem => ({
    id: "base-branch",
    label: "Base branch on origin",
    ok,
    detail,
    fix: "Push the base branch to origin, or set `baseBranch` in the entry to the branch origin uses.",
  });
  if (blocked !== undefined) return item(false, blocked);
  const heads = await run(["git", "ls-remote", "--exit-code", "origin", `refs/heads/${base}`], path, env);
  if (!heads.ok || !heads.out.split(/\r?\n/).some((line) => line.endsWith(`\trefs/heads/${base}`))) return item(false, heads.err ? `origin has no ${base}: ${firstLine(heads.err)}` : `origin has no branch named ${base}`);
  return item(true, `origin has ${base} at ${heads.out.slice(0, 7)}`);
}

async function protectionCheck(repository: string, base: string, env: Env): Promise<ChecklistItem> {
  const protect = `On GitHub, under Settings, Branches, protect ${base || "the base branch"}: require a pull request, include administrators, and require at least one status check.`;
  const item = (ok: boolean, detail: string, fix = protect): ChecklistItem => ({ id: "branch-protection", label: "Branch protection on the base branch", ok, detail, fix });
  if (!REPOSITORY.test(repository)) return item(false, "the Catalog entry's repository is not owner/name");
  if (base === "") return item(false, "the Catalog entry names no baseBranch");
  const gh = await run(["gh", "api", `repos/${repository}/branches/${encodeURIComponent(base)}/protection`], tmpdir(), env);
  if (!gh.ok && /command not found|ENOENT/i.test(gh.err)) return item(false, "gh is not installed or not on the PATH", "Install the GitHub CLI and run `gh auth login`, then Recheck.");
  if (!gh.ok && /gh auth login|not logged in|authentication|HTTP 401/i.test(gh.err)) return item(false, `gh is not signed in: ${firstLine(gh.err)}`, "Run `gh auth login`, then Recheck.");
  if (!gh.ok) return item(false, `${base} is not protected: ${firstLine(gh.err) || firstLine(gh.out) || "gh failed"}`);
  let rules: Record<string, unknown>;
  try {
    rules = JSON.parse(gh.out) as Record<string, unknown>;
  } catch {
    return item(false, `gh returned something that is not JSON: ${firstLine(gh.out)}`);
  }
  const statusChecks = (rules.required_status_checks ?? {}) as { contexts?: unknown[]; checks?: unknown[] };
  const contexts = [...(statusChecks.contexts ?? []), ...(statusChecks.checks ?? []).map((c) => (c as { context?: unknown }).context)].filter((c): c is string => typeof c === "string");
  const names = [...new Set(contexts)];
  const missing = [
    rules.required_pull_request_reviews ? undefined : "pull requests are not required",
    (rules.enforce_admins as { enabled?: unknown } | undefined)?.enabled === true ? undefined : "administrators are not included",
    names.length ? undefined : "no status check is required",
  ].filter((m): m is string => m !== undefined);
  if (missing.length) return item(false, missing.join("; "));
  return item(true, `pull requests required, administrators included, required checks: ${names.join(", ")}`);
}

async function workflowCheck(path: string, base: string, blocked: string | undefined, env: Env): Promise<ChecklistItem> {
  const item = (ok: boolean, detail: string): ChecklistItem => ({
    id: "ci-workflow",
    label: "CI workflow on the base branch",
    ok,
    detail,
    fix: `Add a workflow under .github/workflows/ that runs the Station's checks and the secret scan, merge it into ${base || "the base branch"}, then fetch.`,
  });
  if (blocked !== undefined) return item(false, blocked);
  const tree = await run(["git", "ls-tree", "--name-only", `refs/remotes/origin/${base}`, ".github/workflows/"], path, env);
  if (!tree.ok) return item(false, `origin/${base} is not fetched in ${path}`);
  const workflows = tree.out.split(/\r?\n/).filter((file) => /\.ya?ml$/.test(file));
  return workflows.length ? item(true, `origin/${base} has ${workflows.join(", ")}`) : item(false, `origin/${base} has no workflow under .github/workflows/`);
}

async function secretScanCheck(path: string, blocked: string | undefined, env: Env): Promise<ChecklistItem> {
  const item = (ok: boolean, detail: string): ChecklistItem => ({
    id: "secret-scan",
    label: "Secret scan: gitleaks and a pre-push hook",
    ok,
    detail,
    fix: "Install gitleaks on the PATH, and add .git/hooks/pre-push in the clone that runs gitleaks on every push.",
  });
  const gitleaks = await run(["gitleaks", "version"], tmpdir(), env);
  const hook = blocked === undefined ? join(path, ".git", "hooks", "pre-push") : undefined;
  const runnable = (file: string): boolean => {
    const stat = statSync(file);
    return stat.isFile() && (process.platform === "win32" || (stat.mode & 0o111) !== 0);
  };
  const hooked = hook !== undefined && existsSync(hook) && runnable(hook) && /gitleaks/i.test(readFileSync(hook, "utf8"));
  const problems = [
    gitleaks.ok ? undefined : "gitleaks is not on the PATH",
    blocked ?? (hooked ? undefined : ".git/hooks/pre-push does not run gitleaks"),
  ].filter((p): p is string => p !== undefined);
  return problems.length ? item(false, problems.join("; ")) : item(true, `gitleaks ${gitleaks.out || "found"}, and .git/hooks/pre-push runs it`);
}

async function verifySkillCheck(path: string, name: string, base: string, blocked: string | undefined, env: Env): Promise<ChecklistItem> {
  const item = (ok: boolean, detail: string): ChecklistItem => ({
    id: "verify-skill",
    label: "A verify skill",
    ok,
    detail,
    fix: `Write .agents/skills/verify-${name}/SKILL.md in the Station, prove it passes on working code and fails on a broken change, and merge it.`,
  });
  if (blocked !== undefined) return item(false, blocked);
  const skills = join(path, ".agents", "skills");
  const found = existsSync(skills) ? readdirSync(skills).filter((dir) => dir.startsWith("verify-") && existsSync(join(skills, dir, "SKILL.md"))) : [];
  if (found.length) return item(true, `found ${found.map((dir) => `.agents/skills/${dir}/SKILL.md`).join(", ")}`);
  if (base !== "") {
    const remote = await run(["git", "ls-tree", "-r", "--name-only", `refs/remotes/origin/${base}`, ".agents/skills/"], path, env);
    const remoteFound = remote.ok ? remote.out.split(/\r?\n/).filter((file) => /^\.agents\/skills\/verify-[^/]+\/SKILL\.md$/.test(file)) : [];
    if (remoteFound.length) return item(false, `origin/${base} has ${remoteFound.join(", ")}, but the local clone is behind; pull ${base}`);
  }
  return item(false, "no .agents/skills/verify-*/SKILL.md in the Station");
}

function catalogCheck(root: string, name: string): ChecklistItem {
  const item = (ok: boolean, detail: string): ChecklistItem => ({
    id: "catalog-entry",
    label: "Catalog entry the runner can use",
    ok,
    detail,
    fix: "Edit the Catalog entry: list each check with its argv and timeoutMs, give the test check a `cases` command for the Reproduce gate, and list the `testPaths`.",
  });
  try {
    const station = readStation(join(root, "stations"), name);
    const missing = [
      station.checks.length ? undefined : "names no check",
      station.checks.some((check) => check.cases !== undefined) ? undefined : "has no check with a cases command",
      station.testPaths.length ? undefined : "lists no testPaths",
    ].filter((m): m is string => m !== undefined);
    if (missing.length) return item(false, `the entry ${missing.join(", ")}`);
    const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;
    return item(true, `${count(station.checks.length, "check")}, ${station.checks.filter((c) => c.cases !== undefined).length} with cases, ${count(station.testPaths.length, "test path")}`);
  } catch (error) {
    return item(false, (error as Error).message);
  }
}

const stationName = (repo: string): string => repo.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

export async function githubRepos(root: string, env: Env): Promise<GithubRepo[]> {
  const gh = await run(["gh", "repo", "list", "--limit", "200", "--json", "nameWithOwner,description,visibility,isArchived"], tmpdir(), env);
  if (!gh.ok) throw new ItemError(`couldn't list your GitHub repositories: ${firstLine(gh.err) || firstLine(gh.out) || "gh failed"}`);
  let listed: unknown;
  try {
    listed = JSON.parse(gh.out);
  } catch {
    throw new ItemError(`gh returned something that is not JSON: ${firstLine(gh.out)}`);
  }
  const entries = readdirSync(join(root, "stations")).filter((file) => file.endsWith(".md"));
  const attached = new Set(entries.map((file) => entryFields(root, file.slice(0, -3)).repository.toLowerCase()));
  const origin = await run(["git", "remote", "get-url", "origin"], root, env);
  const home = origin.ok ? remoteRepository(origin.out) : undefined;
  if (home !== undefined) attached.add(home.toLowerCase());
  return (Array.isArray(listed) ? (listed as Record<string, unknown>[]) : [])
    .filter((repo) => typeof repo.nameWithOwner === "string" && REPOSITORY.test(repo.nameWithOwner) && repo.isArchived !== true && !attached.has(repo.nameWithOwner.toLowerCase()))
    .map((repo) => {
      const repository = String(repo.nameWithOwner);
      const name = repository.slice(repository.indexOf("/") + 1);
      return {
        repository,
        station: stationName(name),
        path: join(dirname(root), name),
        description: typeof repo.description === "string" ? repo.description : "",
        visibility: String(repo.visibility ?? "").toLowerCase(),
      };
    });
}

export async function attachStation(root: string, input: Record<string, unknown>, env: Env): Promise<{ id: string; path: string; checklist: ChecklistItem[] }> {
  const name = String(input.name ?? "").trim();
  if (!NAME.test(name)) throw new ItemError("names are lowercase words joined by single hyphens, like docs-site");
  if (existsSync(join(root, "stations", `${name}.md`))) throw new ItemError(`stations/${name}.md already exists`);
  const repository = String(input.repository ?? "").trim();
  if (!REPOSITORY.test(repository)) throw new ItemError("the repository is owner/name, like Rakvadium/caleb-mills-dev");
  const given = String(input.path ?? "").trim();
  if (!isAbsolute(given)) throw new ItemError(`the local path must be absolute: ${given || "none given"}`);
  const path = resolve(given);
  if (!existsSync(path)) {
    const clone = await run(["gh", "repo", "clone", repository, path], tmpdir(), env, CLONE_TIMEOUT_MS);
    if (!clone.ok) throw new ItemError(`couldn't clone ${repository} into ${path}: ${firstLine(clone.err) || firstLine(clone.out) || "gh failed"}`);
  }
  const head = await run(["git", "symbolic-ref", "--short", "refs/remotes/origin/HEAD"], path, env);
  const baseBranch = head.ok && head.out.startsWith("origin/") ? head.out.slice("origin/".length) : "main";
  const created = createItem(root, { kind: "station", name, description: "One line on what this Station is.", path, repository, baseBranch });
  return { ...created, checklist: await inspectStation(root, name, env) };
}

const day = (at: Date): string => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;

export async function commissionStation(root: string, name: string, env: Env, at: Date = new Date()): Promise<Commissioning> {
  const checklist = await inspectStation(root, name, env);
  const file = writablePath(root, `stations/${name}.md`);
  const current = readFileSync(file, "utf8");
  if (!COMMISSIONED_LINE.test(current)) throw new ItemError(`stations/${name}.md has no **Commissioned:** line`);
  if (/^\*\*Commissioned:\*\*\s*Yes/im.test(current)) throw new ItemError(`${name} is already commissioned`);
  const failing = checklist.filter((check) => !check.ok);
  if (failing.length) return { commissioned: false, error: `not commissioned: ${failing.map((check) => check.label).join("; ")}`, failing, checklist };
  const on = day(at);
  writeFileSync(file, current.replace(COMMISSIONED_LINE, `**Commissioned:** Yes, on ${on}.`));
  return { commissioned: true, on, checklist };
}
