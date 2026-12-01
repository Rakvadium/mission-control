import assert from "node:assert/strict";
import { test } from "node:test";
import { fixtureRepo } from "./fixture.ts";
import { buildGraph, type Graph } from "./graph.ts";

const graph = buildGraph(fixtureRepo());
const edge = (g: Graph, source: string, target: string) => g.edges.find((e) => e.source === source && e.target === target);

test("every node kind is built from its source", () => {
  const ids = graph.nodes.map((n) => n.id).sort();
  assert.deepEqual(ids, [
    "command:approve",
    "command:dock",
    "command:sim-reset",
    "command:submit.ts",
    "principle:principle-misnamed",
    "principle:principle-prove-it-works",
    "procedure:bug-fix",
    "profile:bug-fix",
    "role:capcom",
    "role:crew",
    "role:flight-director",
    "rule:land-on-go",
    "rule:no-secrets",
    "station:plain",
    "station:sim-station",
    "step:1",
    "step:2",
    "step:3",
    "step:4",
    "template:mission-brief",
    "template:pre-launch-packet",
  ]);
});

test("CAPCOM steps keep their number, title and AGENTS.md line", () => {
  const step = graph.nodes.find((n) => n.id === "step:3");
  assert.equal(step?.label, "Dock");
  assert.equal(step?.order, 3);
  assert.equal(step?.path, "AGENTS.md");
  assert.equal(step?.line, 7);
});

test("roles carry the Crew Roster's assignment, and Station and rule metadata is parsed", () => {
  const meta = (id: string) => graph.nodes.find((n) => n.id === id)?.meta;
  assert.deepEqual(meta("role:capcom"), { provider: "google", harness: "antigravity", model: "gemini" });
  assert.equal(meta("station:sim-station")?.sim, true);
  assert.equal(meta("station:sim-station")?.commissioned, true);
  assert.equal(meta("station:plain")?.commissioned, false);
  assert.equal(meta("rule:no-secrets")?.nonWaivable, true);
  assert.equal(meta("rule:land-on-go")?.nonWaivable, false);
});

test("references become typed edges with their exact file and line", () => {
  assert.deepEqual(edge(graph, "step:3", "command:dock")?.occurrences.map((o) => `${o.file}:${o.line}`), ["AGENTS.md:7"]);
  assert.equal(edge(graph, "step:3", "command:dock")?.kind, "runs");
  assert.equal(edge(graph, "step:3", "rule:no-secrets")?.kind, "follows");
  assert.equal(edge(graph, "step:3", "rule:land-on-go")?.kind, "follows");
  assert.equal(edge(graph, "step:3", "station:sim-station")?.kind, "targets");
  assert.equal(edge(graph, "step:3", "role:crew")?.kind, "involves");
  assert.equal(edge(graph, "step:2", "template:mission-brief")?.kind, "uses");
  assert.equal(edge(graph, "step:1", "profile:bug-fix")?.kind, "flies");
  assert.equal(edge(graph, "step:1", "role:flight-director")?.kind, "involves");
  assert.equal(edge(graph, "profile:bug-fix", "procedure:bug-fix")?.kind, "flies");
  assert.equal(edge(graph, "profile:bug-fix", "template:pre-launch-packet")?.kind, "uses");
  assert.equal(edge(graph, "procedure:bug-fix", "profile:bug-fix")?.kind, "flies");
  assert.equal(edge(graph, "procedure:bug-fix", "principle:principle-prove-it-works")?.kind, "applies");
  assert.equal(edge(graph, "procedure:bug-fix", "command:submit.ts")?.kind, "runs");
  assert.equal(edge(graph, "principle:principle-prove-it-works", "rule:no-secrets")?.kind, "follows");
  assert.equal(edge(graph, "rule:land-on-go", "command:approve")?.kind, "runs");
});

test("a role with a Role File carries it, and its references become the role's edges", () => {
  assert.deepEqual(graph.nodes.find((n) => n.id === "role:crew")?.files, ["ground-support/crew-roster.json", "modules/roles/crew.md"]);
  assert.deepEqual(graph.nodes.find((n) => n.id === "role:capcom")?.files, ["ground-support/crew-roster.json"]);
  assert.equal(edge(graph, "role:crew", "principle:principle-prove-it-works")?.kind, "applies");
  assert.equal(edge(graph, "role:crew", "command:submit.ts")?.kind, "runs");
});

test("a procedure mention is not also read as its Profile, and text outside the steps is not scanned", () => {
  assert.equal(edge(graph, "profile:bug-fix", "profile:bug-fix"), undefined);
  assert.equal(graph.edges.filter((e) => e.target === "command:approve" && e.source.startsWith("step:")).length, 0);
  assert.equal(edge(graph, "station:sim-station", "station:sim-station"), undefined);
  assert.equal(edge(graph, "role:crew", "role:crew"), undefined);
});

test("broken links, dangling references and a principle named unlike its folder are problems", () => {
  const problems = graph.problems.map((p) => `${p.kind} ${p.node} ${p.target}`).sort();
  assert.deepEqual(problems, [
    "broken-link principle:principle-misnamed missing.md",
    "dangling step:4 mc launch",
    "dangling step:4 templates/gone.md",
    "name-mismatch principle:principle-misnamed principle-misnamed",
  ]);
});
