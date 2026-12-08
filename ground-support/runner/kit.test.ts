import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createDock, removeDock } from "./dock.ts";
import { type Harness, kitManifest, packKit, parseHarness } from "./kit.ts";
import { makeStation, sh } from "./test-station.ts";

function text(path: string): string {
  return readFileSync(path, "utf8").replace(/\r\n/g, "\n");
}

const SKILL = "---\nname: verify\ndescription: Verify the site.\n---\n";

function dockAt(seed: Record<string, string>) {
  const root = realpathSync.native(makeStation(seed).root);
  const stationPath = join(root, "station");
  const docksRoot = join(root, "docks");
  const dock = createDock({ missionId: "m-1", station: "site", stationPath, baseBranch: "main", docksRoot });
  const missionControl = join(root, "mission-control");
  return { dockPath: dock.path, stationPath, missionControl, remove: () => removeDock(dock, docksRoot) };
}

test("a Claude Code Crew sees the Station's .agents/skills as .claude/skills, and git sees nothing new", () => {
  const d = dockAt({ "a.txt": "a", ".agents/skills/verify/SKILL.md": SKILL });

  packKit(d.dockPath, "claude-code");

  assert.equal(text(join(d.dockPath, ".claude", "skills", "verify", "SKILL.md")), SKILL);
  assert.equal(existsSync(join(d.dockPath, ".claude", "settings.local.json")), false);
  assert.equal(sh(d.dockPath, "status", "--porcelain"), "");
});

test("other T3 harnesses pack cleanly with no deny configs or duplicate skill links", () => {
  for (const harness of ["codex", "antigravity", "grok-build", "cursor", "muse"] as readonly Harness[]) {
    const d = dockAt({ "a.txt": "a", ".agents/skills/verify/SKILL.md": SKILL });

    packKit(d.dockPath, harness);

    assert.equal(existsSync(join(d.dockPath, ".claude")), false, harness);
    assert.equal(existsSync(join(d.dockPath, ".codex")), false, harness);
    assert.equal(existsSync(join(d.dockPath, ".cursor")), false, harness);
    assert.equal(sh(d.dockPath, "status", "--porcelain"), "", harness);
  }
});

test("parseHarness accepts every known T3 harness and refuses unknown ones", () => {
  for (const harness of ["claude-code", "codex", "antigravity", "grok-build", "cursor", "muse"]) {
    assert.equal(parseHarness(harness), harness);
  }
  assert.throws(() => parseHarness("unknown"), /unknown harness/);
});

test("kitManifest lists the packed harness, Home Repo rules, principles, roles, Profile, Procedure and Station skills", () => {
  const d = dockAt({ "a.txt": "a", ".agents/skills/verify-site/SKILL.md": SKILL });
  mkdirSync(join(d.missionControl, "flight-rules"), { recursive: true });
  mkdirSync(join(d.missionControl, "modules", "principles", "principle-prove-it-works"), { recursive: true });
  mkdirSync(join(d.missionControl, "modules", "roles"), { recursive: true });
  writeFileSync(join(d.missionControl, "flight-rules", "no-secrets.md"), "# No secrets\n");
  writeFileSync(join(d.missionControl, "modules", "roles", "explorer.md"), "# Explorer\n");

  packKit(d.dockPath, "antigravity");
  const manifest = kitManifest(d.missionControl, d.dockPath, "antigravity", "bug-fix");

  assert.deepEqual(manifest, {
    harness: "antigravity",
    flightRules: ["no-secrets"],
    principles: ["principle-prove-it-works"],
    roles: ["explorer"],
    profile: "profiles/bug-fix.md",
    procedure: "modules/procedures/bug-fix.md",
    stationSkills: ["verify-site"],
  });
});
