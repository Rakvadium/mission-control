import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { applyImport, exportZip, MANIFEST, planImport, previewExport, stageZip } from "./archive.ts";
import { fixtureRepo } from "./fixture.ts";
import { buildGraph } from "./graph.ts";
import { ItemError } from "./items.ts";
import { readZip, writeZip } from "./zip.ts";

const statusOf = (plan: { id: string; status: string }[]) => Object.fromEntries(plan.filter((i) => i.status !== "unchanged").map((i) => [i.id, i.status]));

test("a zip round trip keeps names and bytes, stored and deflated", () => {
  const entries = [
    { name: "a.md", data: Buffer.from("x".repeat(5000)) },
    { name: "dir/ü.bin", data: Buffer.from([1, 2, 3]) },
    { name: "empty.txt", data: Buffer.alloc(0) },
  ];
  assert.deepEqual(readZip(writeZip(entries)), entries);
  assert.throws(() => readZip(Buffer.from("not a zip at all, just some bytes")), /not a zip/);
});

test("an everything export holds every editable file and AGENTS.md, and nothing from ground-support", () => {
  const root = fixtureRepo();
  const names = readZip(exportZip(root, buildGraph(root), {}).zip).map((e) => e.name);
  assert.equal(names[0], MANIFEST);
  assert.ok(names.includes("AGENTS.md"));
  assert.ok(names.includes("modules/principles/principle-prove-it-works/SKILL.md"));
  assert.ok(names.includes("stations/sim-station.md"));
  assert.equal(names.some((n) => n.startsWith("ground-support/")), false);
});

test("a selection exports the picked items, plus what they reference when asked", () => {
  const root = fixtureRepo();
  const graph = buildGraph(root);
  const alone = readZip(exportZip(root, graph, { ids: ["profile:bug-fix"] }).zip).map((e) => e.name);
  assert.deepEqual(alone, [MANIFEST, "profiles/bug-fix.md"]);
  const withDeps = readZip(exportZip(root, graph, { ids: ["profile:bug-fix"], withDeps: true }).zip).map((e) => e.name);
  assert.ok(withDeps.includes("modules/procedures/bug-fix.md"));
  assert.ok(withDeps.includes("modules/principles/principle-prove-it-works/SKILL.md"));
  assert.ok(withDeps.includes("templates/pre-launch-packet.md"));
  const preview = previewExport(root, graph, { ids: ["step:2"], withDeps: false });
  assert.deepEqual(preview, { scope: "selection", items: [{ id: "step:2", dependency: false }], files: 1 });
});

test("importing a modified everything export plans adds, changes and deletes, backs up, then applies", () => {
  const source = fixtureRepo();
  writeFileSync(join(source, "flight-rules", "no-secrets.md"), "# No secrets\n\nChanged.\n");
  writeFileSync(join(source, "templates", "debrief.md"), "# Debrief\n");
  const zip = exportZip(source, buildGraph(source), {}).zip;

  const target = fixtureRepo();
  writeFileSync(join(target, "templates", "extra.md"), "# Extra\n");
  const staged = stageZip(zip, "test.zip");
  assert.deepEqual(statusOf(planImport(target, staged)), {
    "rule:no-secrets": "changed",
    "template:debrief": "added",
    "template:extra": "deleted",
  });

  const backups = join(target, "ground-support", "studio", "backups");
  const result = applyImport(target, staged, backups);
  assert.equal(result.written, 2);
  assert.equal(result.deleted, 1);
  assert.equal(readFileSync(join(target, "flight-rules", "no-secrets.md"), "utf8"), "# No secrets\n\nChanged.\n");
  assert.ok(existsSync(join(target, "templates", "debrief.md")));
  assert.equal(existsSync(join(target, "templates", "extra.md")), false);
  assert.ok(existsSync(join(target, "templates")));
  assert.deepEqual(readdirSync(backups), [result.backup.split(/[\\/]/).at(-1)]);
  const backedUp = readZip(readFileSync(result.backup)).map((e) => e.name);
  assert.ok(backedUp.includes("templates/extra.md"));
  assert.deepEqual(statusOf(planImport(target, stageZip(zip, "again"))), {});
});

test("a selection import only adds or overwrites, and line endings alone aren't a change", () => {
  const root = fixtureRepo();
  const zip = writeZip([
    { name: MANIFEST, data: Buffer.from(JSON.stringify({ scope: "selection" })) },
    { name: "templates/mission-brief.md", data: Buffer.from("# Mission Brief\r\n\r\nCAPCOM writes this.\r\n") },
    { name: "stations/new.md", data: Buffer.from("# new\n") },
  ]);
  assert.deepEqual(statusOf(planImport(root, stageZip(zip, "sel"))), { "station:new": "added" });
});

test("staging refuses unsafe paths and archives with no Mission Control files", () => {
  const evil = writeZip([
    { name: MANIFEST, data: Buffer.from(JSON.stringify({ scope: "full" })) },
    { name: "../flight-rules/x.md", data: Buffer.from("x") },
  ]);
  assert.throws(() => stageZip(evil, "evil"), ItemError);
  const nothing = writeZip([{ name: "ground-support/runner/cli.ts", data: Buffer.from("x") }]);
  assert.throws(() => stageZip(nothing, "nothing"), /no Mission Control files/);
  const wrapped = writeZip([{ name: "mission-control-main/flight-rules/x.md", data: Buffer.from("# X\n") }]);
  assert.deepEqual([...stageZip(wrapped, "github").files.keys()], ["flight-rules/x.md"]);
});
