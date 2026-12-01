import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureRepo } from "./fixture.ts";
import { buildGraph } from "./graph.ts";
import { ConflictError, createItem, deleteItem, hash, ItemError, readItemFile, resolveEditable, saveItemFile, writablePath } from "./items.ts";

test("only existing text files in the editable folders, or AGENTS.md, resolve as editable", () => {
  const root = fixtureRepo();
  assert.ok(resolveEditable(root, "flight-rules/no-secrets.md"));
  assert.ok(resolveEditable(root, "modules/principles/principle-prove-it-works/SKILL.md"));
  assert.ok(resolveEditable(root, "AGENTS.md"));
  for (const rel of [
    "ground-support/crew-roster.json",
    "ground-support/runner/cli.ts",
    "flight-rules/../ground-support/crew-roster.json",
    "../outside.md",
    join(root, "..", "elsewhere.md"),
    "flight-rules/missing.md",
    "flight-rules",
    "GLOSSARY.md",
    "",
  ]) {
    assert.equal(resolveEditable(root, rel), undefined, rel);
  }
  assert.equal(resolveEditable(root, 42), undefined);
});

test("writes outside the editable folders are refused", () => {
  const root = fixtureRepo();
  assert.throws(() => writablePath(root, "ground-support/runner/cli.ts"), ItemError);
  assert.throws(() => writablePath(root, "../escape.md"), ItemError);
  assert.throws(() => writablePath(root, "stations/../GLOSSARY.md"), ItemError);
  assert.throws(() => saveItemFile(root, "ground-support/crew-roster.json", "{}", "x"), ItemError);
  assert.equal(writablePath(root, "templates/new.md"), join(root, "templates", "new.md"));
});

test("the roster and runner sources open read-only", () => {
  const root = fixtureRepo();
  assert.equal(readItemFile(root, "ground-support/crew-roster.json")?.editable, false);
  assert.equal(readItemFile(root, "flight-rules/no-secrets.md")?.editable, true);
  assert.equal(readItemFile(root, "ground-support/runner/home.ts"), undefined);
});

test("a save against a stale hash is a conflict and leaves the file alone", () => {
  const root = fixtureRepo();
  const file = join(root, "flight-rules", "no-secrets.md");
  const opened = readItemFile(root, "flight-rules/no-secrets.md");
  assert.ok(opened);
  writeFileSync(file, "# Changed elsewhere\n");
  assert.throws(() => saveItemFile(root, "flight-rules/no-secrets.md", "# Mine\n", opened.hash), ConflictError);
  assert.equal(readFileSync(file, "utf8"), "# Changed elsewhere\n");
  const saved = saveItemFile(root, "flight-rules/no-secrets.md", "# Mine\n", hash("# Changed elsewhere\n"));
  assert.equal(readFileSync(file, "utf8"), "# Mine\n");
  assert.equal(saved.hash, hash("# Mine\n"));
});

test("a save keeps a file's CRLF line endings", () => {
  const root = fixtureRepo();
  const file = join(root, "templates", "mission-brief.md");
  writeFileSync(file, "# Mission Brief\r\n");
  saveItemFile(root, "templates/mission-brief.md", "# Mission Brief\nmore\n", hash("# Mission Brief\r\n"));
  assert.equal(readFileSync(file, "utf8"), "# Mission Brief\r\nmore\r\n");
});

test("each kind is created in its folder with the shape the graph and runner read", () => {
  const root = fixtureRepo();
  const rule = createItem(root, { kind: "rule", name: "no-force-push", description: "Never force push", nonWaivable: true, enforcedBy: "branch protection" });
  assert.deepEqual(rule, { id: "rule:no-force-push", path: "flight-rules/no-force-push.md" });
  assert.equal(readFileSync(join(root, rule.path), "utf8"), "# No force push\n\nNever force push.\n\n**Non-Waivable.**\n\n**Enforced by:** branch protection.\n");
  assert.equal(createItem(root, { kind: "principle", name: "keep-it-small", description: "Small diffs" }).path, "modules/principles/principle-keep-it-small/SKILL.md");
  assert.equal(createItem(root, { kind: "procedure", name: "chore", description: "How to do a chore" }).path, "modules/procedures/chore.md");
  assert.equal(createItem(root, { kind: "profile", name: "chore", title: "Chore", description: "Use for chores" }).path, "profiles/chore.md");
  assert.equal(createItem(root, { kind: "station", name: "docs-site", description: "The docs" }).path, "stations/docs-site.md");
  assert.equal(createItem(root, { kind: "template", name: "debrief", description: "CAPCOM writes this" }).path, "templates/debrief.md");

  const nodes = new Map(buildGraph(root).nodes.map((n) => [n.id, n]));
  assert.equal(nodes.get("rule:no-force-push")?.meta.nonWaivable, true);
  assert.equal(nodes.get("rule:no-force-push")?.meta.enforcedBy, "branch protection.");
  assert.equal(nodes.get("principle:principle-keep-it-small")?.meta.name, "principle-keep-it-small");
  assert.equal(nodes.get("principle:principle-keep-it-small")?.description, "Small diffs");
  assert.equal(nodes.get("station:docs-site")?.meta.commissioned, false);
  assert.equal(nodes.get("station:docs-site")?.meta.sim, false);
  assert.equal(nodes.get("profile:chore")?.label, "chore");
  assert.match(readFileSync(join(root, "profiles", "chore.md"), "utf8"), /```json\n\{ "retryBudget": 3, "gates": \["reproduce", "fix"\] \}\n```/);
  assert.equal(nodes.get("template:debrief")?.label, "Debrief");
});

test("create refuses bad names, duplicates, a rule without its enforcement and unknown kinds", () => {
  const root = fixtureRepo();
  assert.throws(() => createItem(root, { kind: "rule", name: "../x", description: "d", enforcedBy: "e" }), ItemError);
  assert.throws(() => createItem(root, { kind: "rule", name: "Bad Name", description: "d", enforcedBy: "e" }), ItemError);
  assert.throws(() => createItem(root, { kind: "rule", name: "no-secrets", description: "d", enforcedBy: "e" }), /already exists/);
  assert.throws(() => createItem(root, { kind: "rule", name: "fresh", description: "d" }), /enforces/);
  assert.throws(() => createItem(root, { kind: "template", name: "fresh", description: " " }), ItemError);
  assert.throws(() => createItem(root, { kind: "runner", name: "fresh", description: "d" }), /unknown kind/);
});

test("delete moves the item into the trash, and refuses anything that isn't a file-backed item", () => {
  const root = fixtureRepo();
  const trash = join(root, "ground-support", "studio", ".trash");
  const { trashed } = deleteItem(root, "principle:principle-prove-it-works", trash);
  assert.equal(existsSync(join(root, "modules", "principles", "principle-prove-it-works")), false);
  assert.ok(existsSync(join(root, trashed, "SKILL.md")));
  deleteItem(root, "rule:no-secrets", trash);
  assert.equal(existsSync(join(root, "flight-rules", "no-secrets.md")), false);
  assert.throws(() => deleteItem(root, "rule:no-secrets", trash), /does not exist/);
  assert.throws(() => deleteItem(root, "step:3", trash), ItemError);
  assert.throws(() => deleteItem(root, "role:crew", trash), ItemError);
  assert.throws(() => deleteItem(root, "rule:../../AGENTS", trash), ItemError);
  assert.ok(existsSync(join(root, "AGENTS.md")));
});
