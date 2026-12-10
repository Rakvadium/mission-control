import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { isHoldPolicy } from "../runner/policy.ts";
import { runCheck } from "../runner/run-check.ts";
import { findT3, MISSING_CLI } from "../studio/launch.ts";

const USAGE = "usage: node ground-support/workflows/start.ts <station> <mission-id> --brief <file> [--profile <name>] [--pre-launch <policy>] [--land <policy>] [--allow <path>]... [--capcom-thread <thread-id>]";

function envMap(): Record<string, string> {
  return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

async function main(argv: readonly string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      brief: { type: "string" },
      profile: { type: "string" },
      "pre-launch": { type: "string" },
      land: { type: "string" },
      allow: { type: "string", multiple: true },
      "capcom-thread": { type: "string" },
    },
  });
  const [station, missionId] = positionals;
  if (!station || !missionId || !values.brief) {
    console.error(USAGE);
    return 2;
  }
  const briefPath = resolve(values.brief);
  if (!existsSync(briefPath)) {
    console.error(`error: brief file not found: ${briefPath}`);
    return 1;
  }
  if (values["pre-launch"] !== undefined && !isHoldPolicy(values["pre-launch"])) {
    console.error(`error: invalid --pre-launch policy: ${values["pre-launch"]}`);
    return 1;
  }
  if (values.land !== undefined && !isHoldPolicy(values.land)) {
    console.error(`error: invalid --land policy: ${values.land}`);
    return 1;
  }
  const env = envMap();
  const t3 = findT3(env);
  if (!t3) {
    console.error(`error: ${MISSING_CLI}`);
    return 1;
  }
  const capcomThreadId = values["capcom-thread"] ?? env.T3CODE_THREAD_ID;
  const payload = {
    missionId,
    station,
    briefPath,
    ...(values.profile ? { profile: values.profile } : {}),
    ...(values["pre-launch"] ? { preLaunch: values["pre-launch"] } : {}),
    ...(values.land ? { land: values.land } : {}),
    ...(values.allow && values.allow.length > 0 ? { allowedFiles: values.allow } : {}),
    ...(capcomThreadId ? { capcomThreadId } : {}),
  };
  const result = await runCheck({
    name: "t3 workflow start",
    argv: [t3, "workflow", "start", "mission", "--key", missionId, "--input", JSON.stringify(payload), "--json"],
    cwd: resolve(import.meta.dirname, "..", ".."),
    env,
    timeoutMs: 60_000,
    outputCapBytes: 1024 * 1024,
  });
  if (result.outcome === "passed") {
    console.log(result.output.stdout.trim());
    return 0;
  }
  const detail = result.outcome === "failed" ? (result.output.stderr.trim() || result.output.stdout.trim()) : result.outcome === "not-started" ? result.reason : result.outcome;
  console.error(`error: t3 workflow start failed: ${detail}`);
  return 1;
}

process.exitCode = await main(process.argv.slice(2));
