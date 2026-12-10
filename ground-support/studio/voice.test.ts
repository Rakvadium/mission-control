import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { Context } from "../runner/cli.ts";
import { fixtureRepo } from "./fixture.ts";
import { ItemError } from "./items.ts";
import type { Launcher } from "./launch.ts";
import {
  createVoiceSession,
  DEFAULT_VOICE_MODEL,
  executeVoiceTool,
  formatVoiceBrief,
  generateVoiceSample,
  readGeminiApiKey,
  slugMissionId,
  VOICE_CATALOG,
  VOICE_TOOL_DECLARATIONS,
  voiceStatus,
} from "./voice.ts";

function fakeT3(behavior: string): { cli: string; calls: () => string[][] } {
  const dir = mkdtempSync(join(tmpdir(), "fake-voice-t3-"));
  const log = join(dir, "calls.jsonl");
  const script = join(dir, "fake-t3.cjs");
  writeFileSync(
    script,
    `const fs=require("fs");const a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+"\\n");${behavior}`,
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
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]) : []),
  };
}

describe("studio voice", () => {
  it("resolves GEMINI_API_KEY from env first, then ~/.mission-control/gemini.key, without exposing the secret in status", () => {
    const home = mkdtempSync(join(tmpdir(), "mc-voice-home-"));
    assert.equal(readGeminiApiKey({}, home), undefined);
    assert.equal(voiceStatus({}, home).configured, false);

    mkdirSync(join(home, ".mission-control"), { recursive: true });
    writeFileSync(join(home, ".mission-control", "gemini.key"), "  file-key-123  \n");
    assert.equal(readGeminiApiKey({}, home), "file-key-123");
    assert.equal(readGeminiApiKey({ GEMINI_API_KEY: "env-key-456" }, home), "env-key-456");

    const status = voiceStatus({}, home);
    assert.equal(status.configured, true);
    assert.equal(status.model, DEFAULT_VOICE_MODEL);
    assert.equal(status.voices.length, VOICE_CATALOG.length);
    assert.equal(JSON.stringify(status).includes("file-key-123"), false);
  });

  it("mints an ephemeral Gemini Live session with selected voice, model, and persona", async () => {
    const root = fixtureRepo();
    const home = mkdtempSync(join(tmpdir(), "mc-voice-home-"));
    let calledUrl = "";
    let calledKey = "";
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calledUrl = String(url);
      calledKey = (init?.headers as Record<string, string>)["x-goog-api-key"] ?? "";
      return new Response(JSON.stringify({ name: "auth_tokens/ephemeral-abc" }), { status: 200 });
    }) as typeof fetch;

    const session = await createVoiceSession(
      root,
      { GEMINI_API_KEY: "secret-key" },
      { voice: "Fenrir", model: "models/gemini-3.8-live", uiContext: "Viewing Station sim-station", persona: "Short and upbeat" },
      home,
      fakeFetch,
    );
    assert.match(calledUrl, /v1alpha\/auth_tokens$/);
    assert.equal(calledKey, "secret-key");
    assert.match(session.wsUrl, /BidiGenerateContentConstrained\?access_token=auth_tokens%2Fephemeral-abc$/);
    assert.equal(session.wsUrl.includes("secret-key"), false);
    assert.equal(session.voice, "Fenrir");
    assert.equal(session.model, "models/gemini-3.8-live");
    assert.match(session.systemInstruction, /sim-station/);
    assert.match(session.systemInstruction, /Short and upbeat/);
    assert.equal(VOICE_TOOL_DECLARATIONS.length >= 6, true);
  });

  it("generates and caches voice samples via Gemini TTS", async () => {
    const home = mkdtempSync(join(tmpdir(), "mc-voice-tts-"));
    let hits = 0;
    const fakeFetch = (async () => {
      hits++;
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: "AAAA" } }] } }] }),
        { status: 200 },
      );
    }) as typeof fetch;

    const first = await generateVoiceSample({ GEMINI_API_KEY: "k" }, { voice: "Sulafat" }, home, fakeFetch);
    assert.equal(first.voice, "Sulafat");
    assert.equal(first.cached, false);
    assert.equal(first.data, "AAAA");

    const second = await generateVoiceSample({ GEMINI_API_KEY: "k" }, { voice: "Sulafat" }, home, fakeFetch);
    assert.equal(second.cached, true);
    assert.equal(hits, 1);
  });

  it("refuses createVoiceSession cleanly when no API key is configured", async () => {
    const root = fixtureRepo();
    const home = mkdtempSync(join(tmpdir(), "mc-voice-empty-"));
    await assert.rejects(createVoiceSession(root, {}, {}, home), (err: Error) => err instanceof ItemError && /GEMINI_API_KEY/.test(err.message));
  });

  it("launch_mission writes a valid Brief and starts the durable mission workflow directly without double CAPCOM", async () => {
    const root = fixtureRepo();
    const records = mkdtempSync(join(tmpdir(), "mc-voice-rec-"));
    const t3 = fakeT3(`process.stdout.write(JSON.stringify({runId:"wf-run-99"}));`);
    const context = { catalogDir: join(root, "stations"), flightRecordsRoot: records } as Context;
    const launcher: Launcher = { root, env: { T3CODE_CLI_PATH: t3.cli }, file: join(root, "launches.json") };
    const refitCtx = { root, docksRoot: records, flightRecordsRoot: records, env: { T3CODE_CLI_PATH: t3.cli } };

    const out = await executeVoiceTool(context, launcher, refitCtx, "launch_mission", {
      station: "sim-station",
      profile: "quick-fix",
      goal: "Allow filter tokens beneath the search bar to scroll horizontally.",
      doneWhen: "Overflowing filter tokens can be scrolled to reach every chip.",
    });
    assert.equal(out.launched, true);
    assert.equal(out.runId, "wf-run-99");
    assert.equal(out.profile, "quick-fix");
    const brief = readFileSync(String(out.briefPath), "utf8");
    assert.match(brief, /^Goal:\s+Allow filter tokens/m);
    assert.match(brief, /^Done when:\s+Overflowing filter tokens/m);
    assert.equal(t3.calls()[0]?.[0], "workflow");
    assert.equal(t3.calls()[0]?.[1], "start");
    assert.equal(t3.calls()[0]?.[2], "mission");
  });

  it("enforces confirmed=true on server for answer_hold and avoids collisions in slugMissionId", async () => {
    const root = fixtureRepo();
    const records = mkdtempSync(join(tmpdir(), "mc-voice-rec-"));
    const context = { catalogDir: join(root, "stations"), flightRecordsRoot: records } as Context;
    const launcher: Launcher = { root, env: { PATH: "" }, file: join(root, "launches.json") };
    const refitCtx = { root, docksRoot: records, flightRecordsRoot: records, env: { PATH: "" } };

    const holdRes = await executeVoiceTool(context, launcher, refitCtx, "answer_hold", { runId: "r1", wait: "land-hold", choice: "GO", confirmed: false });
    assert.equal(holdRes.needsConfirmation, true);

    const refitFinish = await executeVoiceTool(context, launcher, refitCtx, "finish_refit", { action: "land", confirmed: false });
    assert.equal(refitFinish.needsConfirmation, true);

    const refitStatus = await executeVoiceTool(context, launcher, refitCtx, "get_refit_status", {});
    assert.equal(refitStatus.active, false);

    const slug1 = slugMissionId("Fix filter token overflow beneath search bar", records);
    assert.equal(slug1, "fix-filter-token-overflow-beneath");
    mkdirSync(join(records, slug1));
    assert.equal(slugMissionId("Fix filter token overflow beneath search bar", records), "fix-filter-token-overflow-beneath-2");
    assert.equal(slugMissionId("Enable desktop scrolling for filter tokens beneath the search bar", records), "enable-desktop-scrolling-for");
    assert.match(formatVoiceBrief({ missionId: "m-1", station: "site", profile: "quick-fix", goal: "Fix X", doneWhen: "X works" }), /^Goal:\s+Fix X$/m);
  });
});
