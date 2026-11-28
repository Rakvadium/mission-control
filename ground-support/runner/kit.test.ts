import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createDock, removeDock } from "./dock.ts";
import { kitDigest, kitManifest, packKit, parseHarness, requireMeasuredDenies } from "./kit.ts";
import { makeStation, sh } from "./test-station.ts";

function text(path: string): string {
  return readFileSync(path, "utf8").replace(/\r\n/g, "\n");
}

const SKILL = "---\nname: verify\ndescription: Verify the site.\n---\n";

function dockAt(seed: Record<string, string>) {
  const { root, stationPath } = makeStation(seed);
  const docksRoot = join(root, "docks");
  const dock = createDock({ missionId: "m-1", station: "site", stationPath, baseBranch: "main", docksRoot });
  const paths = { missionControl: join(root, "mission-control"), flightRecords: join(root, "flight-records"), simKeys: join(root, "sim-keys"), backups: join(root, "backups") };
  return { dockPath: dock.path, stationPath, paths, remove: () => removeDock(dock, docksRoot) };
}

function denies(dockPath: string): string[] {
  return JSON.parse(text(join(dockPath, ".claude", "settings.local.json"))).permissions.deny;
}

test("a Claude Code Crew sees the Station's .agents/skills as .claude/skills, and git sees nothing new", () => {
  const d = dockAt({ "a.txt": "a", ".agents/skills/verify/SKILL.md": SKILL });

  packKit(d.dockPath, "claude-code", d.paths);

  assert.equal(text(join(d.dockPath, ".claude", "skills", "verify", "SKILL.md")), SKILL);
  assert.equal(sh(d.dockPath, "status", "--porcelain"), "");
});

test("the Kit denies edits to the Crew's settings, Mission Control and Flight Records, and blocks writes outside the Dock", () => {
  const d = dockAt({ "a.txt": "a" });

  const { digest } = packKit(d.dockPath, "claude-code", d.paths);

  const settings = JSON.parse(text(join(d.dockPath, ".claude", "settings.local.json")));
  assert.equal(settings.permissions.blockWritesOutsideWorkingDirectories, true);
  const rules = denies(d.dockPath);
  assert.ok(rules.includes("Edit(/.claude/**)"));
  for (const [folder, path] of [["mission-control", d.paths.missionControl], ["flight-records", d.paths.flightRecords]] as const) {
    const rule = rules.find((candidate) => candidate.endsWith(`/${folder}/**)`)) ?? "";
    assert.match(rule, /^Edit\(\/\/[^\\]+\)$/, folder);
    assert.ok(rule.includes(path.split(/[\\/]/).slice(-2).join("/")), rule);
    if (process.platform === "win32") {
      assert.match(rule, /^Edit\(\/\/[a-z]\//, rule);
    }
  }
  assert.ok(rules.some((rule) => rule.startsWith("Read(//") && rule.endsWith("/sim-keys/**)")), "the Crew can't read the Sim answer keys");
  for (const verb of ["Read", "Edit"]) {
    assert.ok(rules.some((rule) => rule.startsWith(`${verb}(//`) && rule.endsWith("/backups/**)")), `the Crew can't ${verb} the backups of the answer keys`);
  }
  assert.ok(rules.includes("Bash(git push *)") && rules.includes("Bash(gh *)"));
  assert.equal(digest, kitDigest(d.dockPath, "claude-code"));
  assert.match(digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(sh(d.dockPath, "status", "--porcelain"), "");
});

test("the digest changes when the Crew's settings change, and is undefined when they're gone", () => {
  const d = dockAt({ "a.txt": "a" });
  const { digest } = packKit(d.dockPath, "claude-code", d.paths);

  writeFileSync(join(d.dockPath, ".claude", "settings.local.json"), "{}");

  assert.notEqual(kitDigest(d.dockPath, "claude-code"), digest);
  assert.equal(kitDigest(join(d.dockPath, "missing"), "claude-code"), undefined);
});

test("a harness whose denies haven't been measured is refused", () => {
  assert.throws(() => requireMeasuredDenies("antigravity"), /no measured permission denies/);
  const d = dockAt({ "a.txt": "a" });
  assert.throws(() => packKit(d.dockPath, "antigravity", d.paths), /no measured permission denies/);
  assert.equal(existsSync(join(d.dockPath, ".claude")), false);
  assert.equal(kitDigest(d.dockPath, "antigravity"), undefined);
});

test("a Grok Build Crew gets its denies in .claude/settings.local.json with plain absolute paths, and no skills link", () => {
  const d = dockAt({ "a.txt": "a", ".agents/skills/verify/SKILL.md": SKILL });

  const { digest, denies: packed } = packKit(d.dockPath, "grok-build", d.paths);

  const rules = denies(d.dockPath);
  assert.deepEqual(packed, rules);
  assert.ok(rules.includes("Edit(./.claude/**)") && rules.includes("Edit(./.grok/**)"));
  for (const [verb, path] of [["Edit", d.paths.missionControl], ["Edit", d.paths.flightRecords], ["Read", d.paths.simKeys], ["Edit", d.paths.simKeys], ["Read", d.paths.backups], ["Edit", d.paths.backups]] as const) {
    assert.ok(rules.includes(`${verb}(${path.split("\\").join("/")}/**)`), `${verb} ${path}`);
  }
  assert.ok(rules.every((rule) => !rule.includes("\\") && !rule.includes("(//")), "Grok reads // as literal text");
  assert.ok(rules.includes("Bash(git push *)") && rules.includes("Bash(gh *)") && rules.includes("Bash(node *mc.ts *)"));
  assert.equal(existsSync(join(d.dockPath, ".claude", "skills")), false);
  assert.equal(digest, kitDigest(d.dockPath, "grok-build"));
  assert.equal(sh(d.dockPath, "status", "--porcelain"), "");
});

test("a Cursor Crew gets .cursor/cli.json denying writes to Mission Control, Flight Records and its own config, and the Sim keys both ways", () => {
  const d = dockAt({ "a.txt": "a" });

  const { digest, denies: packed } = packKit(d.dockPath, "cursor", d.paths);

  const settings = JSON.parse(text(join(d.dockPath, ".cursor", "cli.json")));
  assert.deepEqual(settings.permissions.allow, []);
  const rules: string[] = settings.permissions.deny;
  assert.deepEqual(packed, rules);
  for (const path of [d.paths.missionControl, d.paths.flightRecords, d.paths.simKeys, d.paths.backups]) {
    assert.ok(rules.includes(`Write(${path})`) && rules.includes(`Write(${path.split("\\").join("/")}/*)`), path);
  }
  for (const path of [d.paths.simKeys, d.paths.backups]) {
    assert.ok(rules.includes(`Read(${path})`) && rules.includes(`Read(${join(path, "*")})`), path);
  }
  assert.ok(rules.includes("Write(*/.cursor/*)"));
  assert.ok(rules.includes("Shell(git push)") && rules.includes("Shell(gh)") && rules.includes("Shell(*:*mc.ts*)"));
  assert.equal(digest, kitDigest(d.dockPath, "cursor"));
  assert.equal(sh(d.dockPath, "status", "--porcelain"), "");
});

test("a Codex Crew gets a sandbox profile that can write the Dock and its git metadata but not hooks, Mission Control or Flight Records, plus forbidden-command rules", () => {
  const d = dockAt({ "a.txt": "a" });

  const { digest, denies: packed } = packKit(d.dockPath, "codex", d.paths);

  const config = text(join(d.dockPath, ".codex", "config.toml"));
  const rules = text(join(d.dockPath, ".codex", "rules", "crew.rules"));
  assert.match(config, /^default_permissions = "crew"$/m);
  assert.match(config, /^sandbox = "mxc"$/m);
  assert.match(config, /^extends = ":workspace"$/m);
  const entry = (path: string, access: string) => `${JSON.stringify(path)} = "${access}"`;
  const common = join(d.stationPath, ".git");
  for (const line of [
    entry(d.paths.missionControl, "read"),
    entry(d.paths.flightRecords, "read"),
    entry(d.paths.simKeys, "deny"),
    entry(d.paths.backups, "deny"),
    entry(common, "write"),
    entry(join(common, "hooks"), "read"),
    entry(join(common, "config"), "read"),
    `".codex" = "read"`,
    `".git" = "read"`,
  ]) {
    assert.ok(config.split("\n").includes(line), line);
  }
  assert.ok(config.split("\n").some((line) => line.startsWith(JSON.stringify(join(common, "worktrees")).slice(0, -1)) && line.endsWith(`= "write"`)), "the Dock's own git dir is writable");
  assert.match(rules, /prefix_rule\(pattern = \["git", "push"\], decision = "forbidden"\)/);
  assert.match(rules, /prefix_rule\(pattern = \[\["gh", "gh.exe"\]\], decision = "forbidden"\)/);
  assert.ok(rules.includes(JSON.stringify(`${d.paths.missionControl.split("\\").join("/")}/ground-support/runner/mc.ts`)));
  assert.ok(packed.some((rule) => rule.includes(`"git", "push"`)) && packed.includes(entry(d.paths.missionControl, "read")));
  assert.equal(digest, kitDigest(d.dockPath, "codex"));
  assert.equal(sh(d.dockPath, "status", "--porcelain"), "");
});

test("each harness's digest covers every file its Kit wrote, and changes when any of them changes", () => {
  for (const [harness, files] of [["grok-build", [".claude/settings.local.json"]], ["cursor", [".cursor/cli.json"]], ["codex", [".codex/config.toml", ".codex/rules/crew.rules"]]] as const) {
    for (const file of files) {
      const d = dockAt({ "a.txt": "a" });
      const { digest } = packKit(d.dockPath, harness, d.paths);
      assert.match(digest, /^sha256:[0-9a-f]{64}$/, harness);

      writeFileSync(join(d.dockPath, file), `${text(join(d.dockPath, file))}\n`);

      assert.notEqual(kitDigest(d.dockPath, harness), digest, `${harness} ${file}`);
      rmSync(join(d.dockPath, file));
      assert.equal(kitDigest(d.dockPath, harness), undefined, `${harness} ${file}`);
    }
  }
});

test("a Station that already has .claude/skills keeps its own folder", () => {
  const own = "---\nname: own\ndescription: The Station's own Claude skill.\n---\n";
  const d = dockAt({ ".agents/skills/verify/SKILL.md": SKILL, ".claude/skills/own/SKILL.md": own });

  packKit(d.dockPath, "claude-code", d.paths);

  assert.equal(text(join(d.dockPath, ".claude", "skills", "own", "SKILL.md")), own);
  assert.equal(existsSync(join(d.dockPath, ".claude", "skills", "verify")), false);
});

test("a Station without .agents/skills gets no skills link", () => {
  const d = dockAt({ "a.txt": "a" });
  packKit(d.dockPath, "claude-code", d.paths);
  assert.equal(existsSync(join(d.dockPath, ".claude", "skills")), false);
});

test("packing twice keeps one working link and the same digest, and undocking leaves no worktree behind", () => {
  const d = dockAt({ "a.txt": "a", ".agents/skills/verify/SKILL.md": SKILL });
  const first = packKit(d.dockPath, "claude-code", d.paths);
  assert.deepEqual(packKit(d.dockPath, "claude-code", d.paths), first);

  assert.equal(text(join(d.dockPath, ".claude", "skills", "verify", "SKILL.md")), SKILL);
  assert.equal(sh(d.dockPath, "status", "--porcelain"), "");

  d.remove();

  assert.equal(existsSync(d.dockPath), false);
  assert.equal(sh(d.stationPath, "worktree", "list").split("\n").length, 1);
});

test("exactly the five known harnesses are accepted as names", () => {
  for (const harness of ["claude-code", "codex", "antigravity", "grok-build", "cursor"]) {
    assert.equal(parseHarness(harness), harness);
  }
  for (const other of ["claude", "Codex", "gemini", ""]) {
    assert.throws(() => parseHarness(other), /unknown harness/, other);
  }
});

test("the Kit manifest lists the Flight Rules, principles, Profile, Procedure, Station skills and denies a Dock was packed with", () => {
  const d = dockAt({ "a.txt": "a", ".agents/skills/verify/SKILL.md": SKILL, ".agents/skills/deploy/SKILL.md": SKILL });
  for (const dir of ["flight-rules", "modules/principles/principle-b", "modules/principles/principle-a"]) mkdirSync(join(d.paths.missionControl, dir), { recursive: true });
  for (const rule of ["no-secrets.md", "land-on-go.md", "notes.txt"]) writeFileSync(join(d.paths.missionControl, "flight-rules", rule), "# r");
  const kit = packKit(d.dockPath, "claude-code", d.paths);

  const manifest = kitManifest(d.paths.missionControl, d.dockPath, "claude-code", "bug-fix", kit);

  assert.deepEqual(manifest.flightRules, ["land-on-go", "no-secrets"]);
  assert.deepEqual(manifest.principles, ["principle-a", "principle-b"]);
  assert.deepEqual(manifest.stationSkills, ["deploy", "verify"]);
  assert.deepEqual([manifest.profile, manifest.procedure], ["profiles/bug-fix.md", "modules/procedures/bug-fix.md"]);
  assert.equal(manifest.digest, kit.digest);
  assert.ok(manifest.denies.includes("Edit(/.claude/**)"));
});
