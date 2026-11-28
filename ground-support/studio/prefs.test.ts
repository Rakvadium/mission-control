import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ItemError } from "./items.ts";
import { readPrefs, ROCKET_COLORS, setRocketColor } from "./prefs.ts";

test("a rocket colour from the palette is kept per mission id in the Studio's own preferences file", () => {
  const file = join(mkdtempSync(join(tmpdir(), "prefs-")), "skyport-prefs.json");
  assert.deepEqual(readPrefs(file), { rockets: {} });
  assert.deepEqual(setRocketColor(file, { missionId: "fix-nav-404", color: ROCKET_COLORS[2] }), { missionId: "fix-nav-404", color: ROCKET_COLORS[2] });
  setRocketColor(file, { missionId: "sim-tally-1", color: ROCKET_COLORS[5] });
  setRocketColor(file, { missionId: "fix-nav-404", color: ROCKET_COLORS[7] });
  assert.deepEqual(readPrefs(file), { rockets: { "fix-nav-404": ROCKET_COLORS[7], "sim-tally-1": ROCKET_COLORS[5] } });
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
  assert.deepEqual(readPrefs(file), { rockets: {} });
});

test("an unreadable preferences file reads as no preferences, and the next colour replaces it", () => {
  const file = join(mkdtempSync(join(tmpdir(), "prefs-")), "skyport-prefs.json");
  for (const text of ["{\"rockets\":", "[]", "{\"rockets\":[1]}"]) {
    writeFileSync(file, text);
    assert.deepEqual(readPrefs(file), { rockets: {} }, text);
  }
  setRocketColor(file, { missionId: "fix-nav-404", color: ROCKET_COLORS[1] });
  assert.deepEqual(readPrefs(file), { rockets: { "fix-nav-404": ROCKET_COLORS[1] } });
});

test("a rocket colour needs a plain object with string fields", () => {
  const file = join(mkdtempSync(join(tmpdir(), "prefs-")), "skyport-prefs.json");
  for (const input of [null, [], "fix-nav-404", 7, { missionId: 404, color: ROCKET_COLORS[0] }, { missionId: "fix-nav-404", color: [ROCKET_COLORS[0]] }]) {
    assert.throws(() => setRocketColor(file, input), ItemError, JSON.stringify(input));
  }
  assert.deepEqual(readPrefs(file), { rockets: {} });
});

test("reading preferences keeps only safe mission ids with palette colours", () => {
  const file = join(mkdtempSync(join(tmpdir(), "prefs-")), "skyport-prefs.json");
  writeFileSync(file, JSON.stringify({ rockets: { "fix-nav-404": ROCKET_COLORS[3], constructor: ROCKET_COLORS[4], "../x": ROCKET_COLORS[0], "m-2": "red;background:url(x)", "m-3": 5 } }));
  assert.deepEqual(readPrefs(file), { rockets: { "fix-nav-404": ROCKET_COLORS[3], constructor: ROCKET_COLORS[4] } });
});
