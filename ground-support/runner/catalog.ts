import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GATE_KINDS, type GateKind, gateSequenceProblem, isGateKind } from "./gate.ts";
import { type BlastRadiusLimits, DEFAULT_HOLDS, DEFAULT_LOW_RISK, type HoldPolicy, type HoldSettings, isHoldPolicy, isReviewPolicy, type ReviewPolicy } from "./policy.ts";
import type { Step } from "./verify.ts";

export type Station = {
  readonly name: string;
  readonly repository: string;
  readonly path: string;
  readonly baseBranch: string;
  readonly env: readonly string[];
  readonly testPaths: readonly string[];
  readonly protectedPaths: readonly string[];
  readonly setup: readonly Step[];
  readonly checks: readonly CatalogCheck[];
  readonly sim: boolean;
};

export type PinnedStation = Station & { readonly digest: string };

export type Argv = readonly [string, ...string[]];

export type CatalogCheck = Step & { readonly cases?: Argv };

const DEFAULT_OUTPUT_CAP = 1024 * 1024;

export type ProfileSettings = {
  readonly name: string;
  readonly retryBudget: number;
  readonly gates: readonly GateKind[];
  readonly plan: boolean;
  readonly review: ReviewPolicy;
  readonly holds: HoldSettings;
};

export type Profile = ProfileSettings & { readonly digest: string };

export const UNPINNED_PROFILE: ProfileSettings = {
  name: "bug-fix",
  retryBudget: 3,
  gates: ["reproduce", "fix"],
  plan: true,
  review: "single",
  holds: DEFAULT_HOLDS,
};

export function normalizeProfile(profile: Partial<ProfileSettings> | undefined): ProfileSettings {
  if (profile === undefined) {
    return UNPINNED_PROFILE;
  }
  return {
    name: profile.name ?? UNPINNED_PROFILE.name,
    retryBudget: profile.retryBudget ?? UNPINNED_PROFILE.retryBudget,
    gates: profile.gates ?? UNPINNED_PROFILE.gates,
    plan: profile.plan ?? true,
    review: profile.review ?? "single",
    holds: {
      preLaunch: profile.holds?.preLaunch ?? DEFAULT_HOLDS.preLaunch,
      land: profile.holds?.land ?? DEFAULT_HOLDS.land,
      lowRisk: {
        maxFiles: profile.holds?.lowRisk?.maxFiles ?? DEFAULT_LOW_RISK.maxFiles,
        maxLines: profile.holds?.lowRisk?.maxLines ?? DEFAULT_LOW_RISK.maxLines,
      },
    },
  };
}

export function readProfile(profilesDir: string, name: string): Profile {
  const file = join(profilesDir, `${name}.md`);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name) || !existsSync(file)) {
    throw new Error(`no Profile named ${name} in ${profilesDir}`);
  }
  const raw = jsonBlock(file);
  const budget = raw.retryBudget;
  const gates = Array.isArray(raw.gates) ? (raw.gates as unknown[]) : fail(file, "gates");
  const unknown = gates.find((gate) => !isGateKind(gate));
  if (unknown !== undefined) {
    throw new Error(`${file}: "gates" names ${JSON.stringify(unknown)}, and the runner knows only ${Object.keys(GATE_KINDS).join(", ")}`);
  }
  const known = gates.filter(isGateKind);
  const problem = gateSequenceProblem(known);
  if (problem !== undefined) {
    throw new Error(`${file}: "gates" ${problem}`);
  }
  const plan = raw.plan === undefined ? true : typeof raw.plan === "boolean" ? raw.plan : fail(file, "plan");
  const review = raw.review === undefined ? "single" : isReviewPolicy(raw.review) ? raw.review : fail(file, "review");
  const holds = holdsOf(raw.holds, file);
  return {
    name,
    digest: `sha256:${createHash("sha256").update(readFileSync(file)).digest("hex")}`,
    retryBudget: typeof budget === "number" && Number.isInteger(budget) && budget > 0 ? budget : fail(file, "retryBudget"),
    gates: known,
    plan,
    review,
    holds,
  };
}

export function readStation(catalogDir: string, name: string): Station {
  const file = join(catalogDir, `${name}.md`);
  const raw = jsonBlock(file);
  return {
    name,
    repository: text_(raw, "repository", file),
    path: text_(raw, "path", file),
    baseBranch: text_(raw, "baseBranch", file),
    env: list(raw, "env", file).map((value) => (typeof value === "string" ? value : fail(file, "env"))),
    testPaths: list(raw, "testPaths", file).map((value) => (typeof value === "string" && value !== "" ? value : fail(file, "testPaths"))),
    protectedPaths: list(raw, "protectedPaths", file).map((value) => (typeof value === "string" && value !== "" ? value : fail(file, "protectedPaths"))),
    setup: list(raw, "setup", file).map((value) => step(value, file)),
    checks: list(raw, "checks", file).map((value) => catalogCheck(value, file)),
    sim: raw.sim === undefined ? false : typeof raw.sim === "boolean" ? raw.sim : fail(file, "sim"),
  };
}

export function readPinnedStation(catalogDir: string, name: string): PinnedStation {
  const station = readStation(catalogDir, name);
  const file = join(catalogDir, `${name}.md`);
  return { ...station, digest: `sha256:${createHash("sha256").update(readFileSync(file)).digest("hex")}` };
}

export function jsonBlock(file: string): Record<string, unknown> {
  const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const block = /```json\n([\s\S]*?)\n```/.exec(text)?.[1];
  if (block === undefined) {
    throw new Error(`${file} has no json block for the runner`);
  }
  return JSON.parse(block) as Record<string, unknown>;
}

function catalogCheck(value: unknown, file: string): CatalogCheck {
  const raw = value as Record<string, unknown>;
  const base = step(value, file);
  return raw.cases === undefined ? base : { ...base, cases: argvOf(raw.cases, file, "cases") };
}

function step(value: unknown, file: string): Step {
  const raw = value as Record<string, unknown>;
  const argv = argvOf(raw.argv, file, "argv");
  if (typeof raw.timeoutMs !== "number") {
    return fail(file, "timeoutMs");
  }
  return {
    name: text_(raw, "name", file),
    argv,
    timeoutMs: raw.timeoutMs,
    outputCapBytes: typeof raw.outputCapBytes === "number" ? raw.outputCapBytes : DEFAULT_OUTPUT_CAP,
  };
}

function argvOf(value: unknown, file: string, key: string): [string, ...string[]] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((part) => typeof part === "string")) {
    return fail(file, key);
  }
  return value as [string, ...string[]];
}

function text_(raw: Record<string, unknown>, key: string, file: string): string {
  const value = raw[key];
  return typeof value === "string" && value !== "" ? value : fail(file, key);
}

function list(raw: Record<string, unknown>, key: string, file: string): unknown[] {
  const value = raw[key] ?? [];
  return Array.isArray(value) ? value : fail(file, key);
}

function holdsOf(value: unknown, file: string): HoldSettings {
  if (value === undefined) {
    return DEFAULT_HOLDS;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return fail(file, "holds");
  }
  const raw = value as Record<string, unknown>;
  const policy = (key: string, fallback: HoldPolicy): HoldPolicy =>
    raw[key] === undefined ? fallback : isHoldPolicy(raw[key]) ? raw[key] : fail(file, `holds.${key}`);
  return {
    preLaunch: policy("preLaunch", DEFAULT_HOLDS.preLaunch),
    land: policy("land", DEFAULT_HOLDS.land),
    lowRisk: lowRiskOf(raw.lowRisk, file),
  };
}

function lowRiskOf(value: unknown, file: string): BlastRadiusLimits {
  if (value === undefined) {
    return DEFAULT_LOW_RISK;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return fail(file, "holds.lowRisk");
  }
  const raw = value as Record<string, unknown>;
  const count = (key: string, fallback: number): number =>
    raw[key] === undefined ? fallback : typeof raw[key] === "number" && Number.isInteger(raw[key]) && raw[key] >= 0 ? raw[key] : fail(file, `holds.lowRisk.${key}`);
  return {
    maxFiles: count("maxFiles", DEFAULT_LOW_RISK.maxFiles),
    maxLines: count("maxLines", DEFAULT_LOW_RISK.maxLines),
  };
}

function fail(file: string, key: string): never {
  throw new Error(`${file}: "${key}" is missing or has the wrong type`);
}
