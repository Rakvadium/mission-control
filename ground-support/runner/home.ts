import { readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readProfile } from "./catalog.ts";
import type { Context } from "./cli.ts";
import { ghForge } from "./forge.ts";
import { parseHarness } from "./kit.ts";

export function homeContext(): Context {
  const home = resolve(import.meta.dirname, "..", "..");
  const roster = JSON.parse(readFileSync(join(home, "ground-support", "crew-roster.json"), "utf8")) as {
    crew: { provider: string; harness: string };
    reviewer: { provider: string };
  };
  const env = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  return {
    missionControl: home,
    simKeys: resolve(home, "..", "sim-keys"),
    backups: resolve(home, "..", "backups"),
    catalogDir: join(home, "stations"),
    docksRoot: resolve(home, "..", "docks"),
    flightRecordsRoot: resolve(home, "..", "flight-records"),
    scratchRoot: join(tmpdir(), "mission-control-verify"),
    userHome: homedir(),
    env: process.env,
    forge: (station) => ghForge(station.repository, station.path, env),
    roster: { crew: { provider: roster.crew.provider, harness: parseHarness(roster.crew.harness) }, reviewer: { provider: roster.reviewer.provider } },
    profile: readProfile(join(home, "profiles"), "bug-fix"),
    print: (line) => console.log(line),
  };
}
