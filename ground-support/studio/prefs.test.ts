import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ItemError } from "./items.ts";
import { readPrefs, ROCKET_COLORS, setProposalState, setRocketColor } from "./prefs.ts";

test("a rocket colour from the palette is kept per mission id in the Studio's own preferences file", () => {
  const file = join(mkdtempSync(join(tmpdir(), "prefs-")), "skyport-prefs.json");
  assert.deepEqual(readPrefs(file), { rockets: {}, proposals: {} });
  assert.deepEqual(setRocketColor(file, { missionId: "fix-nav-404", color: ROCKET_COLORS[2] }), { missionId: "fix-nav-404", color: ROCKET_COLORS[2] });
  setRocketColor(file, { missionId: "sim-tally-1", color: ROCKET_COLORS[5] });
  setRocketColor(file, { missionId: "fix-nav-404", color: ROCKET_COLORS[7] });
  assert.deepEqual(readPrefs(file), { rockets: { "fix-nav-404": ROCKET_COLORS[7], "sim-tally-1": ROCKET_COLORS[5] }, proposals: {} });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), readPrefs(file));
});

test("a rocket colour is refused for an unsafe mission id or a colour outside the palette, and nothing is written", () => {
  const file = join(mkdtempSync(join(tmpdir(), "prefs-")), "skyport-prefs.json");
  for (const missionId of ["", "../escape", "__proto__", "Upper", "a".repeat(41), undefined]) {
    assert.throws(() => setRocketColor(file, { missionId, color: ROCKET_COLORS[0] }), ItemError, String(missionId));
  }
  for (const color of ["#000000", "red", "", undefined, ROCKET_COLORS[0]!.toUpperCase()]) {
    assert.throws(() => setRocketColor(file, { missionId: "fix-nav-404", color }), ItemError, String(color));
  }
  assert.deepEqual(readPrefs(file), { rockets: {}, proposals: {} });
});

test("an unreadable preferences file reads as no preferences, and the next colour replaces it", () => {
  const file = join(mkdtempSync(join(tmpdir(), "prefs-")), "skyport-prefs.json");
  for (const text of ["{\"rockets\":", "[]", "{\"rockets\":[1]}"]) {
    writeFileSync(file, text);
    assert.deepEqual(readPrefs(file), { rockets: {}, proposals: {} }, text);
  }
  setRocketColor(file, { missionId: "fix-nav-404", color: ROCKET_COLORS[1] });
  assert.deepEqual(readPrefs(file), { rockets: { "fix-nav-404": ROCKET_COLORS[1] }, proposals: {} });
});

test("a rocket colour needs a plain object with string fields", () => {
  const file = join(mkdtempSync(join(tmpdir(), "prefs-")), "skyport-prefs.json");
  for (const input of [null, [], "fix-nav-404", 7, { missionId: 404, color: ROCKET_COLORS[0] }, { missionId: "fix-nav-404", color: [ROCKET_COLORS[0]] }]) {
    assert.throws(() => setRocketColor(file, input), ItemError, JSON.stringify(input));
  }
  assert.deepEqual(readPrefs(file), { rockets: {}, proposals: {} });
});

test("reading preferences keeps only safe mission ids with palette colours", () => {
  const file = join(mkdtempSync(join(tmpdir(), "prefs-")), "skyport-prefs.json");
  writeFileSync(file, JSON.stringify({ rockets: { "fix-nav-404": ROCKET_COLORS[3], constructor: ROCKET_COLORS[4], "../x": ROCKET_COLORS[0], "m-2": "red;background:url(x)", "m-3": 5 } }));
  assert.deepEqual(readPrefs(file), { rockets: { "fix-nav-404": ROCKET_COLORS[3], constructor: ROCKET_COLORS[4] }, proposals: {} });
});

test("a Proposal Backlog decision is kept per proposal id beside the rocket colours, and open is a decision too", () => {
  const file = join(mkdtempSync(join(tmpdir(), "prefs-")), "skyport-prefs.json");
  setRocketColor(file, { missionId: "fix-nav-404", color: ROCKET_COLORS[2] });
  assert.deepEqual(setProposalState(file, { id: "0123456789ab", state: "accepted" }), { id: "0123456789ab", state: "accepted" });
  setProposalState(file, { id: "ba9876543210", state: "dismissed" });
  setProposalState(file, { id: "0123456789ab", state: "done" });
  setProposalState(file, { id: "ba9876543210", state: "open" });
  assert.deepEqual(readPrefs(file), { rockets: { "fix-nav-404": ROCKET_COLORS[2] }, proposals: { "0123456789ab": "done", ba9876543210: "open" } });
});

test("a decision is refused for a malformed id or an unknown state, and nothing is written", () => {
  const file = join(mkdtempSync(join(tmpdir(), "prefs-")), "skyport-prefs.json");
  for (const input of [null, [], "accepted", { id: "0123456789AB", state: "done" }, { id: "0123456789a", state: "done" }, { id: "__proto__", state: "done" }, { id: 7, state: "done" }, { id: "0123456789ab", state: "rejected" }, { id: "0123456789ab", state: ["done"] }, { id: "0123456789ab" }]) {
    assert.throws(() => setProposalState(file, input), ItemError, JSON.stringify(input));
  }
  assert.deepEqual(readPrefs(file), { rockets: {}, proposals: {} });
});

test("reading preferences keeps only well-formed proposal decisions", () => {
  const file = join(mkdtempSync(join(tmpdir(), "prefs-")), "skyport-prefs.json");
  writeFileSync(file, JSON.stringify({ rockets: {}, proposals: { "0123456789ab": "accepted", "0123456789AB": "done", ba9876543210: "maybe", x: "done" } }));
  assert.deepEqual(readPrefs(file), { rockets: {}, proposals: { "0123456789ab": "accepted" } });
  writeFileSync(file, JSON.stringify({ rockets: {}, proposals: ["accepted"] }));
  assert.deepEqual(readPrefs(file), { rockets: {}, proposals: {} });
});
