import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createDock, removeDock } from "./dock.ts";
import { packKit, parseHarness } from "./kit.ts";
import { makeStation, sh } from "./test-station.ts";

function text(path: string): string {
  return readFileSync(path, "utf8").replace(/\r\n/g, "\n");
}

const SKILL = "---\nname: verify\ndescription: Verify the site.\n---\n";

function dockAt(seed: Record<string, string>): { dockPath: string; stationPath: string; remove: () => void } {
  const { root, stationPath } = makeStation(seed);
  const docksRoot = join(root, "docks");
  const dock = createDock({ missionId: "m-1", station: "site", stationPath, baseBranch: "main", docksRoot });
  return { dockPath: dock.path, stationPath, remove: () => removeDock(dock, docksRoot) };
}

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "kit-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

test("a Claude Code Crew sees the Station's .agents/skills as .claude/skills, and git sees nothing new", () => {
  const d = dockAt({ "a.txt": "a", ".agents/skills/verify/SKILL.md": SKILL });

  packKit(d.dockPath, "claude-code");

  assert.equal(text(join(d.dockPath, ".claude", "skills", "verify", "SKILL.md")), SKILL);
  assert.equal(sh(d.dockPath, "status", "--porcelain"), "");
});

test("other harnesses load .agents/skills natively, so nothing is added for them", () => {
  for (const harness of ["codex", "antigravity", "grok-build", "cursor"] as const) {
    const dir = folder({ ".agents/skills/verify/SKILL.md": SKILL });
    packKit(dir, harness);
    assert.equal(existsSync(join(dir, ".claude")), false, harness);
  }
});

test("a Station that already has .claude/skills keeps its own folder", () => {
  const own = "---\nname: own\ndescription: The Station's own Claude skill.\n---\n";
  const dir = folder({ ".agents/skills/verify/SKILL.md": SKILL, ".claude/skills/own/SKILL.md": own });

  packKit(dir, "claude-code");

  assert.equal(text(join(dir, ".claude", "skills", "own", "SKILL.md")), own);
  assert.equal(existsSync(join(dir, ".claude", "skills", "verify")), false);
});

test("a Station without .agents/skills gets nothing", () => {
  const dir = folder({ "a.txt": "a" });
  packKit(dir, "claude-code");
  assert.equal(existsSync(join(dir, ".claude")), false);
});

test("packing twice keeps one working link, and undocking leaves no worktree behind", () => {
  const d = dockAt({ "a.txt": "a", ".agents/skills/verify/SKILL.md": SKILL });
  packKit(d.dockPath, "claude-code");
  packKit(d.dockPath, "claude-code");

  assert.equal(text(join(d.dockPath, ".claude", "skills", "verify", "SKILL.md")), SKILL);
  assert.equal(sh(d.dockPath, "status", "--porcelain"), "");

  d.remove();

  assert.equal(existsSync(d.dockPath), false);
  assert.equal(sh(d.stationPath, "worktree", "list").split("\n").length, 1);
});

test("exactly the five measured harnesses are accepted", () => {
  for (const harness of ["claude-code", "codex", "antigravity", "grok-build", "cursor"]) {
    assert.equal(parseHarness(harness), harness);
  }
  for (const other of ["claude", "Codex", "gemini", ""]) {
    assert.throws(() => parseHarness(other), /unknown harness/, other);
  }
});
