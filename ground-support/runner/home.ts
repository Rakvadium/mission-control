import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Context } from "./cli.ts";
import { ghForge } from "./forge.ts";
import { parseHarness } from "./kit.ts";

export function homeContext(): Context {
  const home = resolve(import.meta.dirname, "..", "..");
  const mainHome = process.env.MC_MAIN_ROOT ? resolve(process.env.MC_MAIN_ROOT) : home;
  const roster = JSON.parse(readFileSync(join(home, "ground-support", "crew-roster.json"), "utf8")) as {
    crew: { provider: string; harness: string };
    reviewer: { provider: string };
  };
  const env = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  return {
    missionControl: home,
    simKeys: resolve(mainHome, "..", "sim-keys"),
    catalogDir: join(home, "stations"),
    docksRoot: resolve(mainHome, "..", "docks"),
    flightRecordsRoot: resolve(mainHome, "..", "flight-records"),
    scratchRoot: join(tmpdir(), "mission-control-verify"),
    env: process.env,
    forge: (station) => ghForge(station.repository, station.path, env),
    roster: { crew: { provider: roster.crew.provider, harness: parseHarness(roster.crew.harness) }, reviewer: { provider: roster.reviewer.provider } },
    print: (line) => console.log(line),
  };
}
