import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { type Context, main } from "./cli.ts";
import type { Forge } from "./forge.ts";
import { commit, makeStation, sh } from "./test-station.ts";

type Harness = {
  readonly run: (...argv: string[]) => Promise<number>;
  readonly output: string[];
  readonly calls: string[];
  readonly root: string;
  readonly stationPath: string;
  readonly dockPath: string;
};

function harness(): Harness {
  const { root, stationPath } = makeStation({ ".gitignore": "dist/\n", "app/page.txt": "page" });
  const catalogDir = join(root, "stations");
  mkdirSync(catalogDir);
  const wrapper = join(root, "case-wrapper.cjs");
  writeFileSync(
    wrapper,
    "const fs=require('fs');const [mode,file,name]=process.argv.slice(2);if(!fs.existsSync(file)||!fs.readFileSync(file,'utf8').includes(name))process.exit(11);if(mode==='except')process.exit(0);if(fs.readFileSync(file,'utf8').includes('INFRA'))process.exit(12);process.exit(fs.existsSync('app/fix.txt')?0:10);",
  );
  const config = {
    repository: "owner/site",
    path: stationPath,
    baseBranch: "main",
    testPaths: ["**/*.test.txt"],
    setup: [],
    checks: [
      {
        name: "fixed",
        argv: [process.execPath, "-e", "require('fs').existsSync('app/fix.txt') || process.exit(1)"],
        timeoutMs: 20000,
        cases: [process.execPath, wrapper],
      },
    ],
  };
  writeFileSync(join(catalogDir, "site.md"), `# site\n\n\`\`\`json\n${JSON.stringify(config, null, 2)}\n\`\`\`\n`);
  writeFileSync(join(root, "brief.md"), "Fix the page\n\nDone when: app/fix.txt exists.\n");
  const output: string[] = [];
  const calls: string[] = [];
  const forge: Forge = {
    openPullRequest: async (branch) => (calls.push(`open ${branch}`), 5),
    merge: async (pullRequest, headSha) => (calls.push(`merge ${pullRequest} ${headSha}`), "f".repeat(40)),
    closePullRequest: async (pullRequest) => void calls.push(`close ${pullRequest}`),
    deleteRemoteBranch: async (branch) => void calls.push(`delete ${branch}`),
  };
  const context: Context = {
    catalogDir,
    docksRoot: join(root, "docks"),
    flightRecordsRoot: join(root, "flight-records"),
    scratchRoot: join(root, "scratch"),
    env: process.env,
    forge: () => forge,
    crewHarness: "claude-code",
    profile: { name: "bug-fix", retryBudget: 3 },
    print: (line) => void output.push(line),
  };
  return {
    run: (...argv) => main(argv, context),
    output,
    calls,
    root,
    stationPath,
    dockPath: join(root, "docks", "site-m-1"),
  };
}

async function dockAndFix(h: Harness): Promise<string> {
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  assert.equal(await h.run("approve", "m-1", "--allow", "app/**"), 0, h.output.join("\n"));
  return commit(h.dockPath, "app/fix.txt");
}

function writeReview(h: Harness, sha: string, blocking: unknown[] = []): string {
  const file = join(h.root, "review.json");
  writeFileSync(file, JSON.stringify({ sha, blocking, nonBlocking: [] }));
  return file;
}

test("a full mission by hand: dock, push, verify, land, recover", async () => {
  const h = harness();
  const head = await dockAndFix(h);

  assert.equal(await h.run("push", "m-1"), 0, h.output.join("\n"));
  assert.equal(sh(h.stationPath, "ls-remote", "origin", "mission/m-1").split("\t")[0], head);
  assert.equal(await h.run("verify", "m-1"), 0, h.output.join("\n"));
  assert.equal(await h.run("land", "m-1", "--review", writeReview(h, head), "--go"), 0, h.output.join("\n"));
  assert.deepEqual(h.calls, ["open mission/m-1", `merge 5 ${head}`]);

  writeFileSync(join(h.dockPath, ".mission", "mission-report.md"), "Outcome: met");
  assert.equal(await h.run("recover", "m-1", "landed"), 0, h.output.join("\n"));
  const archive = join(h.root, "flight-records", "m-1");
  assert.equal(existsSync(join(archive, "mission", "brief.md")), true);
  assert.equal(existsSync(join(archive, "state.json")), true);
  const kinds = readFileSync(join(archive, "mission", "mission.log"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line.slice(line.indexOf(" ") + 1)).kind);
  assert.deepEqual(kinds, ["docked", "approved", "pushed", "verified", "landed", "recovery"]);
  assert.equal(existsSync(h.dockPath), false);
});

test("before the Flight Director's approval is recorded, verify, push and land refuse", async () => {
  const h = harness();
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  const head = commit(h.dockPath, "app/fix.txt");

  for (const argv of [["verify", "m-1"], ["push", "m-1"], ["land", "m-1", "--review", writeReview(h, head), "--go"]]) {
    h.output.length = 0;
    assert.equal(await h.run(...argv), 1, argv.join(" "));
    assert.match(h.output.join("\n"), /no Scope Lock/, argv.join(" "));
  }
  assert.deepEqual(h.calls, []);
});

test("re-approval voids evidence from the earlier Scope Lock until Verify runs again", async () => {
  const h = harness();
  const head = await dockAndFix(h);
  await h.run("push", "m-1");
  await h.run("verify", "m-1");
  assert.equal(await h.run("approve", "m-1", "--allow", "app/**"), 0, h.output.join("\n"));

  assert.equal(await h.run("land", "m-1", "--review", writeReview(h, head), "--go"), 1);
  assert.match(h.output.join("\n"), /under Scope Lock 2/);

  assert.equal(await h.run("verify", "m-1"), 0, h.output.join("\n"));
  assert.equal(await h.run("land", "m-1", "--review", writeReview(h, head), "--go"), 0, h.output.join("\n"));
});

test("the allowed files come from the approval, so dock refuses them and approve requires them", async () => {
  const h = harness();
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md"), "--allow", "app/**"), 1);
  assert.match(h.output.join("\n"), /dock doesn't take --allow/);

  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  h.output.length = 0;
  assert.equal(await h.run("approve", "m-1"), 1);
  assert.match(h.output.join("\n"), /name at least one allowed file/);
});

test("Land is refused without a Go, and after any commit that wasn't verified", async () => {
  const h = harness();
  const head = await dockAndFix(h);
  await h.run("push", "m-1");
  await h.run("verify", "m-1");

  assert.equal(await h.run("land", "m-1", "--review", writeReview(h, head)), 1);
  assert.match(h.output.join("\n"), /has not given a Go/);

  const later = commit(h.dockPath, "app/extra.txt");
  assert.equal(await h.run("land", "m-1", "--review", writeReview(h, later), "--go"), 1);
  assert.match(h.output.join("\n"), /no passing evidence/);
  assert.deepEqual(h.calls, ["open mission/m-1"]);
});

test("a change outside the allowed files can't Land", async () => {
  const h = harness();
  await dockAndFix(h);
  const head = commit(h.dockPath, "package.json", "{}");
  await h.run("push", "m-1");
  await h.run("verify", "m-1");

  assert.equal(await h.run("land", "m-1", "--review", writeReview(h, head), "--go"), 1);
  assert.match(h.output.join("\n"), /outside the allowed files: package\.json/);
});

test("an aborted mission leaves no Dock, no local branch and no lock behind", async () => {
  const h = harness();
  await dockAndFix(h);
  await h.run("push", "m-1");
  writeFileSync(join(h.dockPath, ".mission", "mission-report.md"), "Outcome: aborted");

  assert.equal(await h.run("recover", "m-1", "discard"), 0, h.output.join("\n"));

  assert.deepEqual(h.calls, ["open mission/m-1", "close 5", "delete mission/m-1"]);
  assert.equal(existsSync(h.dockPath), false);
  assert.equal(sh(h.stationPath, "branch", "--list", "mission/m-1"), "");
  assert.equal(sh(h.stationPath, "worktree", "list").split("\n").length, 1);
  assert.equal(existsSync(join(h.root, "docks", "site.lock")), false);
  assert.equal(await h.run("dock", "site", "m-2", "--brief", join(h.root, "brief.md")), 0);
});

test("an unknown command prints usage", async () => {
  const output: string[] = [];
  const context = { print: (line: string) => void output.push(line) } as unknown as Context;
  assert.equal(await main(["launch"], context), 2);
  assert.match(output.join("\n"), /usage:/);
});

test("mc reproduce refuses without a Scope Lock, and exits 3 when the result is infrastructure", async () => {
  const h = harness();
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  const target = ["--check", "fixed", "--file", "tests/page.test.txt", "--name", "keeps the page"];
  assert.equal(await h.run("reproduce", "m-1", ...target), 1);
  assert.match(h.output.join("\n"), /no Scope Lock/);

  assert.equal(await h.run("approve", "m-1", "--allow", "**"), 0, h.output.join("\n"));
  commit(h.dockPath, "tests/page.test.txt", "keeps the page INFRA");
  h.output.length = 0;
  assert.equal(await h.run("reproduce", "m-1", ...target), 3, h.output.join("\n"));
  assert.match(h.output.join("\n"), /Reproduce infrastructure/);
});

test("mc reproduce exits 5 in Safe Mode after the same real failure twice in a row", async () => {
  const h = harness();
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  assert.equal(await h.run("approve", "m-1", "--allow", "**"), 0, h.output.join("\n"));
  commit(h.dockPath, "tests/page.test.txt", "a different test");
  const target = ["--check", "fixed", "--file", "tests/page.test.txt", "--name", "keeps the page"];
  assert.equal(await h.run("reproduce", "m-1", ...target), 1, h.output.join("\n"));
  assert.equal(await h.run("reproduce", "m-1", ...target), 1, h.output.join("\n"));

  h.output.length = 0;
  assert.equal(await h.run("reproduce", "m-1", ...target), 5, h.output.join("\n"));
  assert.match(h.output.join("\n"), /Reproduce safe-mode/);
});

test("pushing again reuses the mission's PR, and land before any push is refused", async () => {
  const h = harness();
  const head = await dockAndFix(h);
  assert.equal(await h.run("land", "m-1", "--review", writeReview(h, head), "--go"), 1);
  assert.match(h.output.join("\n"), /no pull request; run mc push first/);

  assert.equal(await h.run("push", "m-1"), 0, h.output.join("\n"));
  commit(h.dockPath, "app/more.txt");
  assert.equal(await h.run("push", "m-1"), 0, h.output.join("\n"));
  assert.deepEqual(h.calls, ["open mission/m-1"]);
  assert.match(h.output.join("\n"), /to PR #5/);
});

test("mc reproduce accepts a failing test-only commit once, and says why it refuses a second", async () => {
  const h = harness();
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  assert.equal(await h.run("approve", "m-1", "--allow", "**"), 0, h.output.join("\n"));
  commit(h.dockPath, "tests/page.test.txt", "keeps the page");
  const target = ["--check", "fixed", "--file", "tests/page.test.txt", "--name", "keeps the page"];

  assert.equal(await h.run("reproduce", "m-1", ...target), 0, h.output.join("\n"));
  assert.match(h.output.join("\n"), /Reproduce accepted/);

  h.output.length = 0;
  assert.equal(await h.run("reproduce", "m-1", ...target), 1);
  assert.match(h.output.join("\n"), /already has an accepted Reproduce/);
});

test("mc fix accepts a fix on top of the accepted Reproduce, and the mission log records both gates", async () => {
  const h = harness();
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  assert.equal(await h.run("approve", "m-1", "--allow", "**"), 0, h.output.join("\n"));
  commit(h.dockPath, "tests/page.test.txt", "keeps the page");
  assert.equal(await h.run("fix", "m-1"), 1);
  assert.match(h.output.join("\n"), /no accepted Reproduce/);

  assert.equal(await h.run("reproduce", "m-1", "--check", "fixed", "--file", "tests/page.test.txt", "--name", "keeps the page"), 0, h.output.join("\n"));
  commit(h.dockPath, "app/fix.txt");
  h.output.length = 0;
  assert.equal(await h.run("fix", "m-1"), 0, h.output.join("\n"));
  assert.match(h.output.join("\n"), /Fix accepted/);

  const kinds = readFileSync(join(h.dockPath, ".mission", "mission.log"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line.slice(line.indexOf(" ") + 1)).kind);
  assert.deepEqual(kinds, ["docked", "approved", "fix", "reproduce", "fix"]);
});
