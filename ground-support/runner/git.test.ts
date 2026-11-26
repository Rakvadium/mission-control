import assert from "node:assert/strict";
import { test } from "node:test";
import { changedPaths } from "./git.ts";
import { makeStation, sh } from "./test-station.ts";

test("changedPaths reports both sides of a rename", () => {
  const { stationPath } = makeStation({ "a.txt": "a" });
  sh(stationPath, "mv", "a.txt", "moved.txt");

  assert.deepEqual(changedPaths(stationPath).sort(), ["a.txt", "moved.txt"]);
});
