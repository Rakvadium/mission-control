import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { appendEntry, type LogPaths, LogTampered, readLog } from "./mission-log.ts";

function paths(): LogPaths {
  const dir = mkdtempSync(join(tmpdir(), "mission-log-"));
  return { log: join(dir, "mission.log"), anchor: join(dir, "mission.anchor"), lock: join(dir, "mission.lock") };
}

function lines(path: string): string[] {
  return readFileSync(path, "utf8").split("\n").filter(Boolean);
}

test("entries form an ordered chain stamped by the runner's clock", () => {
  const p = paths();
  const before = Date.now();
  appendEntry(p, "m-1", "docked", { branch: "mission/m-1" });
  appendEntry(p, "m-1", "verified", { verdict: "passed" });

  const entries = readLog(p);
  assert.deepEqual(entries.map((entry) => [entry.seq, entry.kind]), [[1, "docked"], [2, "verified"]]);
  assert.equal(entries[1]?.prev, entries[0]?.hash);
  assert.ok(Date.parse(entries[0]?.at ?? "") >= before - 1000);
  assert.deepEqual(entries[1]?.data, { verdict: "passed" });
});

test("editing a past entry is detected", () => {
  const p = paths();
  appendEntry(p, "m-1", "verified", { verdict: "failed" });
  appendEntry(p, "m-1", "note", {});
  writeFileSync(p.log, readFileSync(p.log, "utf8").replace('"failed"', '"passed"'));

  assert.throws(() => readLog(p), LogTampered);
  assert.throws(() => appendEntry(p, "m-1", "note", {}), LogTampered);
});

test("rewriting the whole log with a fresh, valid chain is caught by the anchor", () => {
  const original = paths();
  appendEntry(original, "m-1", "verified", { verdict: "failed" });
  appendEntry(original, "m-1", "note", {});
  const forged = paths();
  appendEntry(forged, "m-1", "verified", { verdict: "passed" });
  appendEntry(forged, "m-1", "note", {});
  writeFileSync(original.log, readFileSync(forged.log));

  assert.throws(() => readLog(original), LogTampered);
});

test("deleting the newest entry is caught by the anchor", () => {
  const p = paths();
  appendEntry(p, "m-1", "a", {});
  appendEntry(p, "m-1", "b", {});
  writeFileSync(p.log, `${lines(p.log)[0]}\n`);

  assert.throws(() => readLog(p), LogTampered);
});

test("a crash after writing the entry but before the anchor is recovered on the next append", () => {
  const p = paths();
  appendEntry(p, "m-1", "a", {});
  const anchorBefore = readFileSync(p.anchor);
  appendEntry(p, "m-1", "b", {});
  writeFileSync(p.anchor, anchorBefore);

  assert.equal(readLog(p).length, 2);
  appendEntry(p, "m-1", "c", {});
  assert.deepEqual(readLog(p).map((entry) => entry.kind), ["a", "b", "c"]);
});

test("a torn final line from a crash mid-write is dropped on the next append", () => {
  const p = paths();
  appendEntry(p, "m-1", "a", {});
  appendFileSync(p.log, '0123 {"seq":2,"half');

  appendEntry(p, "m-1", "b", {});
  assert.deepEqual(readLog(p).map((entry) => entry.kind), ["a", "b"]);
  assert.equal(lines(p.log).length, 2);
});

test("a lock left by a process that no longer exists is cleared", () => {
  const p = paths();
  writeFileSync(p.lock, "2147483646");
  appendEntry(p, "m-1", "a", {});
  assert.equal(readLog(p).length, 1);
});

test("concurrent writers in separate processes never corrupt the chain", async () => {
  const p = paths();
  const moduleUrl = pathToFileURL(join(import.meta.dirname, "mission-log.ts")).href;
  const script = `const { appendEntry } = await import(${JSON.stringify(moduleUrl)}); const p = JSON.parse(process.argv[1]); for (let i = 0; i < 20; i++) appendEntry(p, "m-1", "w" + process.argv[2], { i });`;
  const writers = [1, 2, 3, 4].map(
    (id) =>
      new Promise<number | null>((resolve) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", script, JSON.stringify(p), String(id)], {
          stdio: "inherit",
        });
        child.on("close", resolve);
      }),
  );

  assert.deepEqual(await Promise.all(writers), [0, 0, 0, 0]);
  const entries = readLog(p);
  assert.equal(entries.length, 80);
  assert.deepEqual(entries.map((entry) => entry.seq), Array.from({ length: 80 }, (_, index) => index + 1));
});
