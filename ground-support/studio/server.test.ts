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
    for (const file of readdirSync(publicDir)) {
      for (const [, path] of readFileSync(join(publicDir, file), "utf8").matchAll(/(?:src|href|from)\s*=?\s*"(\/[\w.-]+)"/g)) assets.add(path!);
    }
    for (const path of ["/api/stations/check", "/api/stations/attach", "/api/stations/commission", "/api/launch", "/api/launches/message"]) {
      const res = await fetch(base + path, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ name: "caleb-mills-dev" }) });
      assert.deepEqual([res.status, await res.json()], [400, { error: "expected json" }], path);
    }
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
