import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { main } from "./cli.ts";
import { ghForge } from "./forge.ts";

const home = resolve(import.meta.dirname, "..", "..");
const env = Object.fromEntries(
  Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
);

process.exitCode = await main(process.argv.slice(2), {
  catalogDir: join(home, "stations"),
  docksRoot: resolve(home, "..", "docks"),
  flightRecordsRoot: resolve(home, "..", "flight-records"),
  scratchRoot: join(tmpdir(), "mission-control-verify"),
  env: process.env,
  forge: (station) => ghForge(station.repository, station.path, env),
  print: (line) => console.log(line),
});
