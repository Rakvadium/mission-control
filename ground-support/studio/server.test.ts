import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

test("the server serves every script and stylesheet the page and its modules load", async () => {
  const server = spawn(process.execPath, [join(import.meta.dirname, "server.ts")], { env: { ...process.env, MC_STUDIO_PORT: "0" } });
  try {
    let output = "";
    while (!/http:\/\/localhost:\d+/.test(output)) {
      const [chunk] = (await once(server.stdout, "data")) as [Buffer];
      output += chunk.toString();
    }
    const base = output.match(/http:\/\/localhost:\d+/)![0];
    const publicDir = join(import.meta.dirname, "public");
    const assets = new Set(["/"]);
    for (const entry of readdirSync(publicDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      for (const [, path] of readFileSync(join(publicDir, entry.name), "utf8").matchAll(/(?:src|href|from|import)\s*[=(]?\s*"(\/[\w.-]+)"/g)) assets.add(path!);
    }
    for (const path of ["/api/stations/check", "/api/stations/attach", "/api/stations/commission", "/api/launch", "/api/launches/message"]) {
      const res = await fetch(base + path, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ name: "caleb-mills-dev" }) });
      assert.deepEqual([res.status, await res.json()], [400, { error: "expected json" }], path);
    }
    const put = (body: string, type = "application/json"): Promise<Response> => fetch(`${base}/api/prefs/rocket`, { method: "PUT", headers: { "content-type": type }, body });
    for (const [res, error] of [
      [await put(JSON.stringify({ missionId: "m-1", color: "#ffd25e" }), "text/plain"), "expected json"],
      [await put(JSON.stringify({ missionId: "../m-1", color: "#ffd25e" })), "a mission id is lowercase letters, digits and hyphens, at most 40"],
      [await put(JSON.stringify({ missionId: "m-1", color: "#000000" })), "#000000 isn't one of the Skyport's rocket colours"],
      [await put("null"), "expected an object with missionId and color"],
      [await put("[]"), "expected an object with missionId and color"],
      [await put(JSON.stringify({ missionId: 7, color: "#ffd25e" })), "a mission id is lowercase letters, digits and hyphens, at most 40"],
    ] as const) assert.deepEqual([res.status, await res.json()], [400, { error }]);
    const decide = (body: string, type = "application/json"): Promise<Response> => fetch(`${base}/api/proposals`, { method: "PUT", headers: { "content-type": type }, body });
    for (const [res, error] of [
      [await decide(JSON.stringify({ id: "0123456789ab", state: "done" }), "text/plain"), "expected json"],
      [await decide(JSON.stringify({ id: "../x", state: "done" })), "a proposal id is 12 lowercase hex digits"],
      [await decide(JSON.stringify({ id: "0123456789ab", state: "rejected" })), "rejected isn't a proposal state: open, accepted, dismissed, done"],
      [await decide("null"), "expected an object with id and state"],
    ] as const) assert.deepEqual([res.status, await res.json()], [400, { error }]);
    const proposals = await fetch(`${base}/api/proposals`);
    assert.equal(proposals.status, 200);
    assert.ok(Array.isArray(await proposals.json()));
    const prefs = (await (await fetch(`${base}/api/prefs`)).json()) as { rocketColors: string[]; rockets: Record<string, string> };
    assert.equal(prefs.rocketColors.length, 12);
    assert.equal(typeof prefs.rockets, "object");
    assert.ok(assets.has("/items.js"));
    for (const path of assets) {
      const res = await fetch(base + path);
      assert.equal(res.status, 200, path);
      await res.arrayBuffer();
    }
  } finally {
    server.kill();
  }
});
