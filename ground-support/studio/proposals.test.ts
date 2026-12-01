import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseProposals, proposalBacklog } from "./proposals.ts";

const report = (...proposals: string[]): string =>
  ["# Mission Report", "", "```text", "Mission:        m-1", "Friction:       slow installs", ...proposals, "```", ""].join("\r\n");

const parsed = (...proposals: string[]): { kind: string; text: string }[] => parseProposals(report(...proposals)).map(({ kind, text }) => ({ kind, text }));

test("a Pathfinder mission's Profile candidate is a Sample Return that keeps its label", () => {
  assert.deepEqual(parsed("Proposals:      - Station Module Proposal: add a verify note", "                - Sample Return: Profile candidate: migrate a config format, one Stage per module"), [
    { kind: "station-module", text: "add a verify note" },
    { kind: "sample-return", text: "Profile candidate: migrate a config format, one Stage per module" },
  ]);
});

test("the template's bullets are one proposal each, a Sample Return by its prefix and a Station Module Proposal otherwise", () => {
  assert.deepEqual(parsed("Proposals:      - Station Module Proposal: add a verify note", "                - Sample Return: promote the review check"), [
    { kind: "station-module", text: "add a verify note" },
    { kind: "sample-return", text: "promote the review check" },
  ]);
});

test("legacy bullets keep a wrapped line with their bullet and drop a named Station or Mission Control", () => {
  assert.deepEqual(
    parsed(
      "Proposals:      - Station Module Proposal (caleb-mills-dev): add `browser press <key>` and `browser focused` commands to verify-portfolio (control-portfolio).",
      "                - Station Module Proposal (caleb-mills-dev): warm Vite cache or retry cold-cache failures",
      "                  for test-storybook in fresh Docks.",
      "                - Sample Return (Mission Control): write review verdicts under Flight Records rather than Crew-writable .mission/.",
    ),
    [
      { kind: "station-module", text: "add `browser press <key>` and `browser focused` commands to verify-portfolio (control-portfolio)." },
      { kind: "station-module", text: "warm Vite cache or retry cold-cache failures for test-storybook in fresh Docks." },
      { kind: "sample-return", text: "write review verdicts under Flight Records rather than Crew-writable .mission/." },
    ],
  );
});

test("legacy prose is one Station Module Proposal, without a trailing Sample Returns: none", () => {
  assert.deepEqual(parsed("Proposals:      Station Module proposal: add a small verify-sim-station skill for library-only Stations. Sample Returns: none."), [
    { kind: "station-module", text: "add a small verify-sim-station skill for library-only Stations." },
  ]);
  assert.deepEqual(parsed("Proposals:      Crew proposed a verify-sim-station skill for running snippets", "                against src/ from a scratchpad."), [
    { kind: "station-module", text: "Crew proposed a verify-sim-station skill for running snippets against src/ from a scratchpad." },
  ]);
});

test("none, empty clauses, a missing field and an empty field give no proposals", () => {
  for (const proposals of [["Proposals:      none"], ["Proposals:      - none"], ["Proposals:      Station Module Proposals: none. Sample Returns: none."], ["Proposals:      Station Module Proposals: none; Sample Returns: none."], ["Proposals:      Station Module Proposals (site): none, Sample Returns (Mission Control): none"],["Proposals:"], ["Proposals:      - Sample Return:"], []]) {
    assert.deepEqual(parsed(...proposals), [], JSON.stringify(proposals));
  }
});

test("the field ends at the next label or the end of the block", () => {
  assert.deepEqual(parsed("Proposals:      add a skill", "Time and cost:  wall 3m"), [{ kind: "station-module", text: "add a skill" }]);
  assert.deepEqual(parseProposals("Proposals: add a skill\n```\nlater: prose"), [{ kind: "station-module", text: "add a skill", raw: "add a skill" }]);
});

test("the backlog reads every mission's report with its Station and decisions, and skips what it can't read", () => {
  const root = mkdtempSync(join(tmpdir(), "proposals-"));
  const mission = (id: string, state: string | undefined, text: string | undefined): void => {
    mkdirSync(join(root, id, "mission"), { recursive: true });
    if (state !== undefined) writeFileSync(join(root, id, "state.json"), state);
    if (text !== undefined) writeFileSync(join(root, id, "mission", "mission-report.md"), text);
  };
  mission("sim-001", JSON.stringify({ station: "sim-station" }), report("Proposals:      - Station Module Proposal: add a note", "                - Sample Return: promote a check"));
  mission("m-002", JSON.stringify({ station: "site" }), report("Proposals:      none"));
  mission("no-report", JSON.stringify({ station: "site" }), undefined);
  mission("bad-state", "{", report("Proposals:      add a skill"));
  mission("no-station", "{}", report("Proposals:      add a skill"));
  mkdirSync(join(root, "Not A Mission"));
  writeFileSync(join(root, "sims.json"), "{}");

  const [note, check] = proposalBacklog(root, {});
  assert.equal(proposalBacklog(root, {}).length, 2);
  assert.deepEqual({ ...note, id: undefined }, { id: undefined, missionId: "sim-001", station: "sim-station", kind: "station-module", text: "add a note", state: "open" });
  assert.equal(check?.kind, "sample-return");
  assert.match(note!.id, /^[0-9a-f]{12}$/);
  assert.notEqual(note!.id, check!.id);
  assert.deepEqual(proposalBacklog(root, {}).map((p) => p.id), [note!.id, check!.id]);
  assert.deepEqual(proposalBacklog(root, { [check!.id]: "dismissed" }).map((p) => p.state), ["open", "dismissed"]);
  assert.deepEqual(proposalBacklog(join(root, "missing"), {}), []);
});
