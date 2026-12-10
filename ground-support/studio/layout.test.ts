import assert from "node:assert/strict";
import { test } from "node:test";

type Spot = { readonly x: number; readonly y: number };
type Station = { readonly id: string; readonly system?: string; readonly sim?: boolean };

const module = new URL("./public/skyport-core.js", import.meta.url).href;
const { SINP, SPACING, clearOfEarth, layout, sectorsOf } = await import(module);

function check(stations: readonly Station[]): void {
  const spots = layout(sectorsOf(stations)).spots as Map<string, { x: number; z: number }>;
  assert.equal(spots.size, stations.length);
  const at: Spot[] = [...spots.values()].map(({ x, z }) => ({ x, y: z * SINP }));
  at.forEach((a, i) => {
    assert.ok(clearOfEarth(a.x, a.y), `Station ${i} of ${at.length} is too close to Earth`);
    for (const b of at.slice(i + 1)) {
      assert.ok(Math.abs(a.x - b.x) / SPACING.x > 0.7 || Math.abs(a.y - b.y) / SPACING.y > 0.7, `two of ${at.length} Stations crowd each other`);
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 9, `two of ${at.length} Stations are closer than 9 units`);
    }
  });
}

test("Skyport planets keep their distance from 1 Station to 40", () => {
  for (const n of [1, 2, 3, 4, 6, 7, 12, 20, 30, 40]) check(Array.from({ length: n }, (_, i) => ({ id: `station-${i}`, sim: i % 9 === 8 })));
});

test("Skyport planets keep their distance inside named systems", () => {
  check(Array.from({ length: 24 }, (_, i) => ({ id: `station-${i}`, system: ["one", "two", "three", "four"][i % 4]! })));
});
