import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Finding = { readonly summary: string; readonly file?: string };

export type ReviewVerdict = {
  readonly sha: string;
  readonly verdict: "approve" | "request-changes";
  readonly blocking: readonly Finding[];
  readonly nonBlocking: readonly Finding[];
};

export type StoredReview = ReviewVerdict & {
  readonly missionId: string;
  readonly scopeLockId: number;
  readonly briefDigest: string;
  readonly threadId: string;
  readonly crewProvider: string;
  readonly reviewerProvider: string;
  readonly at: string;
};

export function parseVerdict(text: string): ReviewVerdict {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`the verdict isn't JSON: ${(error as Error).message}`);
  }
  const value = (raw ?? {}) as Record<string, unknown>;
  const findings = (field: string): Finding[] => {
    const list = value[field];
    if (!Array.isArray(list) || !list.every((item) => typeof item?.summary === "string" && (item.file === undefined || typeof item.file === "string"))) {
      throw new Error(`the verdict's "${field}" must be a list of findings, each with a summary`);
    }
    return list.map((item) => (item.file === undefined ? { summary: item.summary } : { summary: item.summary, file: item.file }));
  };
  if (typeof value.sha !== "string" || !/^[0-9a-f]{40}$/.test(value.sha)) {
    throw new Error('the verdict\'s "sha" must be a full commit SHA');
  }
  if (value.verdict !== "approve" && value.verdict !== "request-changes") {
    throw new Error('the verdict\'s "verdict" must be approve or request-changes');
  }
  const blocking = findings("blocking");
  if (value.verdict === "approve" && blocking.length > 0) {
    throw new Error("the verdict approves with blocking findings");
  }
  return { sha: value.sha, verdict: value.verdict, blocking, nonBlocking: findings("nonBlocking") };
}

export function recordReview(recordsDir: string, review: Omit<StoredReview, "at">): StoredReview & { readonly path: string } {
  const full = { ...review, at: new Date().toISOString() };
  const directory = join(recordsDir, "reviews");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${full.at.replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}.json`);
  writeFileSync(`${path}.tmp`, `${JSON.stringify(full, null, 2)}\n`, { flag: "wx" });
  renameSync(`${path}.tmp`, path);
  return { ...full, path };
}

export function storedReviews(recordsDir: string): StoredReview[] {
  const directory = join(recordsDir, "reviews");
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(directory, name), "utf8")) as StoredReview);
}
