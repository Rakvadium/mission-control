import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export type ScopeLock = {
  readonly id: number;
  readonly approvedAt: string;
  readonly briefDigest: string;
  readonly baseSha: string;
  readonly allowedFiles: readonly string[];
  readonly flightPlan?: FlightPlan;
};

export type FlightPlan = { readonly stages: number; readonly packetDigest: string };

export class ScopeLockRefused extends Error {}

const DIRECTORY = "scope-locks";

export function approveScope(
  recordsDir: string,
  approval: Pick<ScopeLock, "briefDigest" | "baseSha" | "allowedFiles" | "flightPlan">,
): ScopeLock {
  if (approval.flightPlan !== undefined && !(Number.isInteger(approval.flightPlan.stages) && approval.flightPlan.stages > 0)) {
    throw new ScopeLockRefused("a Flight Plan has a whole number of Stages, at least one");
  }
  if (approval.allowedFiles.length === 0) {
    throw new ScopeLockRefused("name at least one allowed file");
  }
  const unsafe = approval.allowedFiles.filter(
    (path) => path === "" || isAbsolute(path) || path.includes("\\") || path.split("/").includes(".."),
  );
  if (unsafe.length > 0) {
    throw new ScopeLockRefused(`allowed files must be relative paths inside the Station: ${unsafe.join(", ")}`);
  }
  const directory = join(recordsDir, DIRECTORY);
  mkdirSync(directory, { recursive: true });
  const lock: ScopeLock = {
    id: (currentScopeLock(recordsDir)?.id ?? 0) + 1,
    approvedAt: new Date().toISOString(),
    ...approval,
  };
  const path = join(directory, `${String(lock.id).padStart(4, "0")}.json`);
  writeFileSync(`${path}.tmp`, `${JSON.stringify(lock, null, 2)}\n`, { flag: "wx" });
  renameSync(`${path}.tmp`, path);
  return lock;
}

export function currentScopeLock(recordsDir: string): ScopeLock | undefined {
  const directory = join(recordsDir, DIRECTORY);
  if (!existsSync(directory)) {
    return undefined;
  }
  const latest = readdirSync(directory)
    .filter((name) => /^\d{4}\.json$/.test(name))
    .sort()
    .at(-1);
  return latest === undefined ? undefined : (JSON.parse(readFileSync(join(directory, latest), "utf8")) as ScopeLock);
}

export function requireScopeLock(recordsDir: string, missionId: string): ScopeLock {
  const lock = currentScopeLock(recordsDir);
  if (lock === undefined) {
    throw new ScopeLockRefused(
      `mission ${missionId} has no Scope Lock: the Flight Director approves the pre-launch packet, then run mc approve`,
    );
  }
  return lock;
}
