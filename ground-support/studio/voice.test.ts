import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { Context } from "../runner/cli.ts";
import { fixtureRepo } from "./fixture.ts";
import { ItemError } from "./items.ts";
import type { Launcher } from "./launch.ts";
import { createVoiceSession, DEFAULT_VOICE_MODEL, executeVoiceTool, readGeminiApiKey, VOICE_TOOL_DECLARATIONS, voiceStatus } from "./voice.ts";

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
    assert.equal(JSON.stringify(status).includes("file-key-123"), false);
  });

  it("mints an ephemeral Gemini Live session and returns constrained WS URL, instruction, and tools", async () => {
    const root = fixtureRepo();
    const home = mkdtempSync(join(tmpdir(), "mc-voice-home-"));
    let calledUrl = "";
    let calledKey = "";
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calledUrl = String(url);
      calledKey = (init?.headers as Record<string, string>)["x-goog-api-key"] ?? "";
      return new Response(JSON.stringify({ name: "auth_tokens/ephemeral-abc" }), { status: 200 });
    }) as typeof fetch;

    const session = await createVoiceSession(root, { GEMINI_API_KEY: "secret-key" }, { voice: "Fenrir", uiContext: "Viewing Station sim-station" }, home, fakeFetch);
    assert.match(calledUrl, /v1alpha\/auth_tokens$/);
    assert.equal(calledKey, "secret-key");
    assert.match(session.wsUrl, /BidiGenerateContentConstrained\?access_token=auth_tokens%2Fephemeral-abc$/);
    assert.equal(session.wsUrl.includes("secret-key"), false);
    assert.equal(session.voice, "Fenrir");
    assert.match(session.systemInstruction, /sim-station/);
    assert.match(session.systemInstruction, /Viewing Station sim-station/);
    assert.equal(VOICE_TOOL_DECLARATIONS.length >= 6, true);
  });

  it("refuses createVoiceSession cleanly when no API key is configured", async () => {
    const root = fixtureRepo();
    const home = mkdtempSync(join(tmpdir(), "mc-voice-empty-"));
    await assert.rejects(createVoiceSession(root, {}, {}, home), (err: Error) => err instanceof ItemError && /GEMINI_API_KEY/.test(err.message));
  });

  it("enforces confirmed=true on server for launch_mission, start_commissioning, and answer_hold", async () => {
    const root = fixtureRepo();
    const records = mkdtempSync(join(tmpdir(), "mc-voice-rec-"));
    const context = { catalogDir: join(root, "stations"), flightRecordsRoot: records } as Context;
    const launcher: Launcher = { root, env: { PATH: "" }, file: join(root, "launches.json") };

    const launchRes = await executeVoiceTool(context, launcher, "launch_mission", { station: "sim-station", request: "Fix bug", confirmed: false });
    assert.equal(launchRes.needsConfirmation, true);

    const commRes = await executeVoiceTool(context, launcher, "start_commissioning", { station: "plain", confirmed: false });
    assert.equal(commRes.needsConfirmation, true);

    const holdRes = await executeVoiceTool(context, launcher, "answer_hold", { runId: "r1", wait: "land-hold", choice: "GO", confirmed: false });
    assert.equal(holdRes.needsConfirmation, true);

    const fleet = await executeVoiceTool(context, launcher, "get_fleet_status", {});
    assert.ok(Array.isArray(fleet.stations));
    assert.ok(Array.isArray(fleet.activeMissions));
  });
});
