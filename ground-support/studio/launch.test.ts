import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureRepo } from "./fixture.ts";
import { ItemError } from "./items.ts";
import { capcomFlags, capcomMessage, capcomTitle, findT3, type Launcher, launchMission, messageCapcom, MISSING_CLI, readLaunches, showThread } from "./launch.ts";

const THREAD = "0f8b6c1e-2a3d-4e5f-8a9b-0c1d2e3f4a5b";
const SHOW = JSON.stringify({
  thread: { threadId: THREAD, title: "CAPCOM: sim-fix-1", status: "running" },
  messages: [{ role: "assistant", text: "Docked sim-fix-1.\nWaiting for your approval." }],
  error: null,
});

type Call = { readonly argv: string[]; readonly input: string };

function fakeT3(behavior: string): { cli: string; dir: string; calls: () => Call[] } {
  const dir = mkdtempSync(join(tmpdir(), "fake-t3-"));
  const log = join(dir, "calls.jsonl");
  const script = join(dir, "fake-t3.cjs");
  writeFileSync(
    script,
    `const fs=require("fs");const a=process.argv.slice(2);let input="";process.stdin.on("data",(c)=>input+=c);process.stdin.on("end",()=>{fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({argv:a,input})+"\\n");${behavior}});`,
  );
  const cli = join(dir, process.platform === "win32" ? "t3.cmd" : "t3");
  if (process.platform === "win32") {
    writeFileSync(cli, `@"${process.execPath}" "${script}" %*\r\n`);
  } else {
    writeFileSync(cli, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(cli, 0o755);
  }
  return {
    cli,
    dir,
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Call) : []),
  };
}

function baseEnv(extra: Record<string, string>): Record<string, string> {
  const home = mkdtempSync(join(tmpdir(), "no-t3-home-"));
  const keep = Object.fromEntries(["SystemRoot", "ComSpec", "PATHEXT"].flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key]!]])));
  return { ...keep, PATH: "", HOME: home, USERPROFILE: home, ...extra };
}

const CANNED = `if(a[1]==="start")process.stdout.write(JSON.stringify({threadId:${JSON.stringify(THREAD)},title:"x"}));if(a[1]==="show")process.stdout.write(${JSON.stringify(SHOW)});if(a[1]==="send")process.stdout.write("sent\\n");`;

function launcher(behavior = CANNED): Launcher & { calls: () => Call[] } {
  const root = fixtureRepo();
  const t3 = fakeT3(behavior);
  return { root, env: baseEnv({ T3CODE_CLI_PATH: t3.cli }), file: join(root, "launches.json"), calls: t3.calls };
}

test("CAPCOM's message is the request, then the Station when the request doesn't name it, then the mission id", () => {
  assert.equal(capcomMessage("  The nav link 404s.\nRepro: click Blog.  ", "caleb-mills-dev", "fix-nav"), "The nav link 404s.\nRepro: click Blog.\nStation: caleb-mills-dev\nUse mission id fix-nav.");
  assert.equal(capcomMessage("Bug on caleb-mills-dev: the nav link 404s.", "caleb-mills-dev"), "Bug on caleb-mills-dev: the nav link 404s.");
  assert.equal(capcomMessage("Bug on caleb-mills-dev-old: x", "caleb-mills-dev"), "Bug on caleb-mills-dev-old: x\nStation: caleb-mills-dev");
  assert.equal(capcomTitle("Bug on caleb-mills-dev: the nav link 404s on mobile", "fix-nav"), "CAPCOM: fix-nav");
  assert.equal(capcomTitle("Bug on caleb-mills-dev: the nav link 404s on mobile\nmore"), "CAPCOM: Bug on caleb-mills-dev: the nav link…");
  assert.equal(capcomTitle("Fix the sum"), "CAPCOM: Fix the sum");
  assert.equal(capcomTitle(`Fix ${"x".repeat(200)}`).length, 60);
  assert.equal(capcomMessage("Bug on sim.station", "sim+station"), "Bug on sim.station\nStation: sim+station");
});

test("the Crew Roster's capcom harness maps to T3's provider instance id, and the model passes through", () => {
  const root = fixtureRepo();
  const roster = join(root, "ground-support", "crew-roster.json");
  const cases: [string, string][] = [["claude-code", "claudeAgent"], ["codex", "codex"], ["antigravity", "antigravity"], ["grok-build", "grok"], ["cursor", "cursor"]];
  for (const [harness, provider] of cases) {
    writeFileSync(roster, JSON.stringify({ capcom: { provider: "p", harness, model: "m-1" } }));
    assert.deepEqual(capcomFlags(root), ["--provider", provider, "--model", "m-1"], harness);
  }
  writeFileSync(roster, JSON.stringify({ capcom: { harness: "vim", model: "m" } }));
  assert.throws(() => capcomFlags(root), /harness T3 doesn't know: vim/);
  writeFileSync(roster, JSON.stringify({ capcom: { harness: "codex" } }));
  assert.throws(() => capcomFlags(root), /no model/);
});

test("a launch starts CAPCOM's thread in the Mission Control root with the message on stdin, and records it", async () => {
  const l = launcher();
  const out = await launchMission(l, { station: "sim-station", request: "The sum is off by one.\nSee test/sum.test.js.", missionId: "sim-fix-1" }, new Date("2026-11-28T10:00:00Z"));
  assert.deepEqual(out, { threadId: THREAD, title: "CAPCOM: sim-fix-1" });
  assert.deepEqual(l.calls(), [
    {
      argv: ["thread", "start", "--title", "CAPCOM: sim-fix-1", "--provider", "antigravity", "--model", "gemini", "--json", l.root, "-"],
      input: "The sum is off by one.\nSee test/sum.test.js.\nStation: sim-station\nUse mission id sim-fix-1.",
    },
  ]);
  assert.deepEqual(readLaunches(l.file), [{ threadId: THREAD, title: "CAPCOM: sim-fix-1", station: "sim-station", missionId: "sim-fix-1", request: "The sum is off by one.\nSee test/sum.test.js.", at: "2026-11-28T10:00:00.000Z" }]);
});

test("an unreadable launches file is set aside, not lost, and the launch is recorded fresh", async () => {
  const l = launcher();
  writeFileSync(l.file, "{\"half\":");
  await launchMission(l, { station: "sim-station", request: "Fix the sum" });
  assert.deepEqual(readLaunches(l.file).map((launch) => launch.title), ["CAPCOM: Fix the sum"]);
  const aside = readdirSync(l.root).filter((name) => name.startsWith("launches.json.unreadable-"));
  assert.equal(aside.length, 1);
  assert.equal(readFileSync(join(l.root, aside[0]!), "utf8"), "{\"half\":");
  assert.equal(existsSync(`${l.file}.tmp`), false);
});

test("an empty thread id in T3's JSON falls through to the id in its text", async () => {
  const l = launcher(`process.stdout.write(JSON.stringify({threadId:"",note:"thread ${THREAD}"}));`);
  assert.equal((await launchMission(l, { station: "sim-station", request: "Fix the sum" })).threadId, THREAD);
});

test("a thread id is read from plain text when T3 prints no JSON, and launches append in order", async () => {
  const l = launcher(`process.stdout.write("Started thread ${THREAD}\\n");`);
  await launchMission(l, { station: "sim-station", request: "Bug on sim-station: \"quotes\" & 100% <odd> chars", missionId: "" });
  await launchMission(l, { station: "sim-station", request: "second" });
  const launches = readLaunches(l.file);
  assert.deepEqual(launches.map((launch) => [launch.title, launch.threadId, "missionId" in launch]), [["CAPCOM: Bug on sim-station: \"quotes\" & 100%…", THREAD, false], ["CAPCOM: second", THREAD, false]]);
  assert.equal(l.calls()[0]!.input, "Bug on sim-station: \"quotes\" & 100% <odd> chars");
  assert.equal(l.calls()[0]!.argv[3], "CAPCOM: Bug on sim-station: \"quotes\" & 100%…");
});

test("a launch refuses an unknown or uncommissioned Station, an empty request and an unsafe mission id, without calling T3", async () => {
  const l = launcher();
  const refusals: [Record<string, unknown>, RegExp][] = [
    [{ station: "nowhere", request: "x" }, /no entry named nowhere/],
    [{ station: "../AGENTS", request: "x" }, /no entry named/],
    [{ request: "x" }, /no entry named \(none\)/],
    [{ station: "plain", request: "x" }, /plain isn't commissioned/],
    [{ station: "sim-station", request: "   " }, /request is empty/],
    [{ station: "sim-station", request: "x", missionId: "Bad Id" }, /mission id is lowercase/],
    [{ station: "sim-station", request: "x", missionId: "../escape" }, /mission id is lowercase/],
    [{ station: "sim-station", request: "x", missionId: "-lead" }, /mission id is lowercase/],
  ];
  for (const [input, message] of refusals) await assert.rejects(launchMission(l, input), (error: Error) => error instanceof ItemError && message.test(error.message), JSON.stringify(input));
  assert.deepEqual(l.calls(), []);
  assert.equal(existsSync(l.file), false);
});

test("without T3's CLI the launch says how to get it, and records nothing", async () => {
  const root = fixtureRepo();
  const env = baseEnv({ T3CODE_CLI_PATH: join(root, "missing", "t3.cmd") });
  assert.equal(findT3(env), undefined);
  await assert.rejects(launchMission({ root, env, file: join(root, "launches.json") }, { station: "sim-station", request: "x" }), new ItemError(MISSING_CLI));
  assert.equal(existsSync(join(root, "launches.json")), false);
});

test("the CLI is found on the PATH, then in ~/.t3/bin, when T3CODE_CLI_PATH isn't set", () => {
  const t3 = fakeT3("");
  assert.equal(findT3(baseEnv({ PATH: t3.dir })), t3.cli);
  const home = join(t3.dir, "..", `home-${Date.now()}`);
  const bin = join(home, ".t3", "bin");
  const shim = join(bin, process.platform === "win32" ? "t3.cmd" : "t3");
  assert.equal(findT3(baseEnv({ HOME: home, USERPROFILE: home })), undefined);
  mkdirSync(bin, { recursive: true });
  writeFileSync(shim, "");
  assert.equal(findT3(baseEnv({ HOME: home, USERPROFILE: home })), shim);
});

test("messages go only to threads a launch started, through t3 thread send with the text on stdin", async () => {
  const l = launcher();
  await assert.rejects(messageCapcom(l, { threadId: THREAD, text: "Flight Director: approved" }), /no launch from the Studio started thread/);
  assert.deepEqual(l.calls(), []);
  await launchMission(l, { station: "sim-station", request: "x" });
  await assert.rejects(messageCapcom(l, { threadId: "someone-else", text: "hi" }), ItemError);
  await assert.rejects(messageCapcom(l, { threadId: THREAD, text: "  " }), /message is empty/);
  assert.deepEqual(await messageCapcom(l, { threadId: THREAD, text: "Flight Director: approved.\nGo ahead." }), { threadId: THREAD, sent: true });
  assert.deepEqual(l.calls().at(-1), { argv: ["thread", "send", THREAD, "-"], input: "Flight Director: approved.\nGo ahead." });
});

test("a thread view parses t3 thread show's JSON, falls back to its text, and refuses unknown threads", async () => {
  const l = launcher();
  await assert.rejects(showThread(l, THREAD), ItemError);
  await launchMission(l, { station: "sim-station", request: "x" });
  assert.deepEqual(await showThread(l, THREAD), { threadId: THREAD, title: "CAPCOM: sim-fix-1", status: "running", latest: { role: "assistant", text: "Docked sim-fix-1.\nWaiting for your approval." } });
  assert.deepEqual(l.calls().at(-1)!.argv, ["thread", "show", THREAD, "--json", "--messages", "1"]);
  const plain = { ...l, env: baseEnv({ T3CODE_CLI_PATH: fakeT3(`process.stdout.write("CAPCOM: x\\n${THREAD}  idle\\n");`).cli }) };
  assert.deepEqual(await showThread(plain, THREAD), { threadId: THREAD, text: `CAPCOM: x\n${THREAD}  idle` });
});

test("a failing t3 surfaces its error, and the launch isn't recorded", async () => {
  const l = launcher(`process.stderr.write("No project contains that path\\n");process.exit(1);`);
  await assert.rejects(launchMission(l, { station: "sim-station", request: "x" }), /^Error: t3 thread start failed: No project contains that path$/);
  assert.equal(existsSync(l.file), false);
});
