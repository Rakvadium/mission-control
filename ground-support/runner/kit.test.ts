import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createDock, removeDock } from "./dock.ts";
import { packKit, parseHarness } from "./kit.ts";
import { makeStation, sh } from "./test-station.ts";

function text(path: string): string {
  return readFileSync(path, "utf8").replace(/\r\n/g, "\n");
}

const SKILL = "---\nname: verify\ndescription: Verify the site.\n---\n";

function dockAt(seed: Record<string, string>): { dockPath: string; stationPath: string; docksRoot: string; remove: () => void } {
  const { root, stationPath } = makeStation(seed);
  const docksRoot = join(root, "docks");
  const dock = createDock({ missionId: "m-1", station: "site", stationPath, baseBranch: "main", docksRoot });
  return { dockPath: dock.path, stationPath, docksRoot, remove: () => removeDock(dock, docksRoot) };
}

test("a Claude Code Crew sees the Station's .agents/skills as .claude/skills, and git sees nothing new", () => {
  const d = dockAt({ "a.txt": "a", ".agents/skills/verify/SKILL.md": SKILL });

  packKit(d.dockPath, "claude-code");

  assert.equal(text(join(d.dockPath, ".claude", "skills", "verify", "SKILL.md")), SKILL);
  assert.equal(sh(d.dockPath, "status", "--porcelain"), "");
});

test("other harnesses load .agents/skills natively, so nothing is added for them", () => {
  for (const harness of ["codex", "antigravity", "grok-build", "cursor"] as const) {
    const d = dockAt({ "a.txt": "a", ".agents/skills/verify/SKILL.md": SKILL });
    packKit(d.dockPath, harness);
    assert.equal(existsSync(join(d.dockPath, ".claude")), false, harness);
  }
});

test("a Station that already tracks .claude/skills keeps its own folder", () => {
  const own = "---\nname: own\ndescription: The Station's own Claude skill.\n---\n";
  const d = dockAt({ ".agents/skills/verify/SKILL.md": SKILL, ".claude/skills/own/SKILL.md": own });

  packKit(d.dockPath, "claude-code");

  assert.equal(text(join(d.dockPath, ".claude", "skills", "own", "SKILL.md")), own);
  assert.equal(existsSync(join(d.dockPath, ".claude", "skills", "verify")), false);
});

test("a Station without .agents/skills gets nothing", () => {
  const d = dockAt({ "a.txt": "a" });
  packKit(d.dockPath, "claude-code");
  assert.equal(existsSync(join(d.dockPath, ".claude")), false);
});

test("packing twice is harmless, and undocking removes the link without touching the Station", () => {
  const d = dockAt({ "a.txt": "a", ".agents/skills/verify/SKILL.md": SKILL });
  packKit(d.dockPath, "claude-code");
  packKit(d.dockPath, "claude-code");

  d.remove();

  assert.equal(existsSync(d.dockPath), false);
  assert.equal(text(join(d.stationPath, ".agents", "skills", "verify", "SKILL.md")), SKILL);
});

test("only the five measured harnesses are accepted", () => {
  assert.equal(parseHarness("codex"), "codex");
  assert.throws(() => parseHarness("claude"), /unknown harness/);
});
