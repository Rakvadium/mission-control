import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { collectStatuses, type Context, main } from "./cli.ts";
import type { Forge, PullRequestState } from "./forge.ts";
import type { Harness as CrewHarness } from "./kit.ts";
import { writeLandRecord } from "./land.ts";
import { approveScope } from "./scope-lock.ts";
import { commit, makeStation, sh } from "./test-station.ts";

type Harness = {
  readonly run: (...argv: string[]) => Promise<number>;
  readonly output: string[];
  readonly calls: string[];
  readonly root: string;
  readonly stationPath: string;
  readonly dockPath: string;
  readonly context: Context;
  pullRequest: PullRequestState;
};

function harness(reviewerProvider = "openai", crewHarness: CrewHarness = "claude-code"): Harness {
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
  mkdirSync(join(root, "mission-control", "profiles"), { recursive: true });
  copyFileSync(join(import.meta.dirname, "..", "..", "profiles", "bug-fix.md"), join(root, "mission-control", "profiles", "bug-fix.md"));
  writeFileSync(join(root, "brief.md"), "Mission: m-1\nGoal:        The page keeps its fix\nDone when:   app/fix.txt exists.\n");
  const output: string[] = [];
  const calls: string[] = [];
  const h: Harness = {
    run: (...argv) => main(argv, context),
    output,
    calls,
    root,
    stationPath,
    dockPath: join(root, "docks", "site-m-1"),
    get context() {
      return context;
    },
    pullRequest: { state: "open", headSha: "" },
  };
  const forge: Forge = {
    readPullRequest: async () => h.pullRequest,
    openPullRequest: async (branch, _base, title) => (calls.push(`open ${branch}: ${title}`), 5),
    merge: async (pullRequest, headSha) => (calls.push(`merge ${pullRequest} ${headSha}`), "f".repeat(40)),
    closePullRequest: async (pullRequest) => void calls.push(`close ${pullRequest}`),
    deleteRemoteBranch: async (branch) => void calls.push(`delete ${branch}`),
  };
  const context: Context = {
    missionControl: join(root, "mission-control"),
    simKeys: join(root, "sim-keys"),
    catalogDir,
    docksRoot: join(root, "docks"),
    flightRecordsRoot: join(root, "flight-records"),
    scratchRoot: join(root, "scratch"),
    env: process.env,
    forge: () => forge,
    roster: { crew: { provider: "anthropic", harness: crewHarness }, reviewer: { provider: reviewerProvider } },
    print: (line) => void output.push(line),
  };
  return h;
}

const OPENED = "open mission/m-1: The page keeps its fix";

async function reproduceAndFix(h: Harness): Promise<string> {
  assert.equal(await h.run("reproduce", "m-1", "--check", "fixed", "--file", "tests/page.test.txt", "--name", "keeps the page"), 0, h.output.join("\n"));
  const head = commit(h.dockPath, "app/fix.txt");
  assert.equal(await h.run("fix", "m-1"), 0, h.output.join("\n"));
  return head;
}

async function dockAndFix(h: Harness): Promise<string> {
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  assert.equal(await h.run("approve", "m-1", "--allow", "app/**", "--allow", "tests/**"), 0, h.output.join("\n"));
  commit(h.dockPath, "tests/page.test.txt", "keeps the page");
  return reproduceAndFix(h);
}

let verdicts = 0;

function writeReview(h: Harness, sha: string, verdict = "approve", blocking: unknown[] = []): string {
  const file = join(h.root, `verdict-${(verdicts += 1)}.json`);
  writeFileSync(file, JSON.stringify({ sha, verdict, blocking, nonBlocking: [] }));
  return file;
}

function review(h: Harness, sha: string, verdict = "approve", blocking: unknown[] = []): Promise<number> {
  return h.run("review", "m-1", "--verdict", writeReview(h, sha, verdict, blocking), "--thread", "thread-1");
}

function logKinds(path: string): string[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line.slice(line.indexOf(" ") + 1)).kind);
}

test("a full mission: dock, reproduce, fix, push, land, recover", async () => {
  const h = harness();
  const head = await dockAndFix(h);

  assert.equal(await h.run("push", "m-1"), 0, h.output.join("\n"));
  assert.equal(sh(h.stationPath, "ls-remote", "origin", "mission/m-1").split("\t")[0], head);
  assert.equal(await review(h, head), 0, h.output.join("\n"));
  assert.equal(await h.run("land", "m-1", "--go"), 0, h.output.join("\n"));
  assert.deepEqual(h.calls, [OPENED, `merge 5 ${head}`]);
  const landed = JSON.parse(readFileSync(join(h.root, "flight-records", "m-1", "land.json"), "utf8"));
  assert.equal(landed.headSha, head);
  assert.equal(landed.mergedBy, "runner");

  writeFileSync(join(h.dockPath, ".mission", "mission-report.md"), "Outcome: met");
  assert.equal(await h.run("recover", "m-1", "landed"), 0, h.output.join("\n"));
  const archive = join(h.root, "flight-records", "m-1");
  assert.equal(existsSync(join(archive, "mission", "brief.md")), true);
  assert.equal(existsSync(join(archive, "state.json")), true);
  assert.equal(existsSync(join(archive, "mission", "mission.log")), false);
  assert.deepEqual(logKinds(join(archive, "mission.log")), ["docked", "approved", "reproduce", "fix", "pushed", "reviewed", "landed", "recovery"]);
  assert.equal(existsSync(h.dockPath), false);
});

test("before the Flight Director's approval is recorded, push and land refuse", async () => {
  const h = harness();
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  const head = commit(h.dockPath, "app/fix.txt");

  for (const argv of [["push", "m-1"], ["land", "m-1", "--go"]]) {
    h.output.length = 0;
    assert.equal(await h.run(...argv), 1, argv.join(" "));
    assert.match(h.output.join("\n"), /no Scope Lock/, argv.join(" "));
  }
  assert.deepEqual(h.calls, []);
});

test("push refuses a HEAD without an accepted Fix, and a Brief without a Goal", async () => {
  const h = harness();
  writeFileSync(join(h.root, "brief.md"), "Fix the page\n");
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  assert.equal(await h.run("approve", "m-1", "--allow", "app/**", "--allow", "tests/**"), 0, h.output.join("\n"));
  commit(h.dockPath, "tests/page.test.txt", "keeps the page");
  assert.equal(await h.run("push", "m-1"), 1);
  assert.match(h.output.join("\n"), /no accepted Fix under Scope Lock 1; run mc fix/);

  await reproduceAndFix(h);
  h.output.length = 0;
  assert.equal(await h.run("push", "m-1"), 1);
  assert.match(h.output.join("\n"), /no Goal line/);
  assert.equal(sh(h.stationPath, "ls-remote", "origin", "mission/m-1"), "");
});

test("re-approval voids the Fix from the earlier Scope Lock until Reproduce and Fix pass again", async () => {
  const h = harness();
  const head = await dockAndFix(h);
  await h.run("push", "m-1");
  assert.equal(await h.run("approve", "m-1", "--allow", "app/**", "--allow", "tests/**"), 0, h.output.join("\n"));

  assert.equal(await h.run("land", "m-1", "--go"), 1);
  assert.match(h.output.join("\n"), /under Scope Lock 2/);

  assert.equal(await h.run("reproduce", "m-1", "--check", "fixed", "--file", "tests/page.test.txt", "--name", "keeps the page"), 0, h.output.join("\n"));
  assert.equal(await h.run("fix", "m-1"), 0, h.output.join("\n"));
  assert.equal(await review(h, head), 0, h.output.join("\n"));
  assert.equal(await h.run("land", "m-1", "--go"), 0, h.output.join("\n"));
});

test("Land is refused without a Go, and after any commit that has no accepted Fix", async () => {
  const h = harness();
  const head = await dockAndFix(h);
  await h.run("push", "m-1");

  assert.equal(await review(h, head), 0, h.output.join("\n"));
  assert.equal(await h.run("land", "m-1"), 1);
  assert.match(h.output.join("\n"), /has not given a Go/);

  const later = commit(h.dockPath, "app/extra.txt");
  assert.equal(await h.run("land", "m-1", "--go"), 1);
  assert.match(h.output.join("\n"), /no accepted Fix with passing evidence/);
  assert.deepEqual(h.calls, [OPENED]);
});

test("a PR merged outside the runner at the Fix commit is recorded as landed, once", async () => {
  const h = harness();
  const head = await dockAndFix(h);
  await h.run("push", "m-1");
  writeFileSync(join(h.dockPath, ".mission", "mission-report.md"), "Outcome: met");
  assert.equal(await h.run("recover", "m-1", "landed"), 1);
  assert.match(h.output.join("\n"), /no recorded Land/);

  h.pullRequest = { state: "merged", headSha: head, mergedSha: "e".repeat(40) };
  assert.equal(await h.run("land", "m-1"), 0, h.output.join("\n"));
  assert.match(h.output.join("\n"), /merged outside the runner/);
  assert.deepEqual(h.calls, [OPENED]);
  const landed = JSON.parse(readFileSync(join(h.root, "flight-records", "m-1", "land.json"), "utf8"));
  assert.deepEqual([landed.mergedSha, landed.mergedBy], ["e".repeat(40), "outside"]);

  assert.equal(await h.run("land", "m-1", "--go"), 1);
  assert.match(h.output.join("\n"), /already landed/);
  assert.equal(await h.run("recover", "m-1", "landed"), 0, h.output.join("\n"));
});

test("a PR merged outside the runner at a commit without an accepted Fix is a hold, and a closed PR can't Land", async () => {
  const h = harness();
  await dockAndFix(h);
  await h.run("push", "m-1");

  h.pullRequest = { state: "merged", headSha: "c".repeat(40), mergedSha: "e".repeat(40) };
  assert.equal(await h.run("land", "m-1", "--go"), 4);
  assert.match(h.output.join("\n"), /merged outside the runner at c{40}, which has no accepted Fix/);
  assert.equal(existsSync(join(h.root, "flight-records", "m-1", "land.json")), false);

  h.pullRequest = { state: "closed", headSha: "c".repeat(40) };
  assert.equal(await h.run("land", "m-1", "--go"), 1);
  assert.match(h.output.join("\n"), /closed without a merge/);
});

test("an aborted mission leaves no Dock, no local branch and no lock behind", async () => {
  const h = harness();
  await dockAndFix(h);
  await h.run("push", "m-1");
  writeFileSync(join(h.dockPath, ".mission", "mission-report.md"), "Outcome: aborted");

  assert.equal(await h.run("recover", "m-1", "discard"), 0, h.output.join("\n"));

  assert.deepEqual(h.calls, [OPENED, "close 5", "delete mission/m-1"]);
  assert.equal(existsSync(h.dockPath), false);
  assert.equal(sh(h.stationPath, "branch", "--list", "mission/m-1"), "");
  assert.equal(sh(h.stationPath, "worktree", "list").split("\n").length, 1);
  assert.equal(existsSync(join(h.root, "docks", "site.lock")), false);
  assert.equal(await h.run("dock", "site", "m-2", "--brief", join(h.root, "brief.md")), 0);
});

test("pushing again reuses the mission's PR, and land before any push is refused", async () => {
  const h = harness();
  const head = await dockAndFix(h);
  assert.equal(await h.run("land", "m-1", "--go"), 1);
  assert.match(h.output.join("\n"), /no pull request; run mc push first/);

  assert.equal(await h.run("push", "m-1"), 0, h.output.join("\n"));
  commit(h.dockPath, "app/more.txt");
  assert.equal(await h.run("fix", "m-1"), 0, h.output.join("\n"));
  assert.equal(await h.run("push", "m-1"), 0, h.output.join("\n"));
  assert.deepEqual(h.calls, [OPENED]);
  assert.match(h.output.join("\n"), /to PR #5/);
});

test("an unknown command prints usage", async () => {
  const output: string[] = [];
  const context = { print: (line: string) => void output.push(line) } as unknown as Context;
  assert.equal(await main(["launch"], context), 2);
  assert.match(output.join("\n"), /usage:/);
});

test("the allowed files come from the approval, so dock refuses them and approve requires each with its own flag", async () => {
  const h = harness();
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md"), "--allow", "app/**"), 1);
  assert.match(h.output.join("\n"), /dock doesn't take --allow/);

  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  h.output.length = 0;
  assert.equal(await h.run("approve", "m-1"), 1);
  assert.match(h.output.join("\n"), /name at least one allowed file/);

  h.output.length = 0;
  assert.equal(await h.run("approve", "m-1", "--allow", "app/**", "tests/**"), 1);
  assert.match(h.output.join("\n"), /unexpected arguments: tests\/\*\*/);
  assert.equal(existsSync(join(h.root, "flight-records", "m-1", "scope-locks")), false);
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

  const kinds = readFileSync(join(h.root, "flight-records", "m-1", "mission.log"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line.slice(line.indexOf(" ") + 1)).kind);
  assert.deepEqual(kinds, ["docked", "approved", "fix", "reproduce", "fix"]);
  assert.equal(existsSync(join(h.dockPath, ".mission", "mission.log")), false);
});

test("mc review stores an approving verdict for HEAD in Flight Records, bound to the mission, Brief, Scope Lock and Reviewer thread", async () => {
  const h = harness();
  const head = await dockAndFix(h);

  assert.equal(await review(h, head), 0, h.output.join("\n"));

  const dir = join(h.root, "flight-records", "m-1", "reviews");
  const [name] = readdirSync(dir);
  const stored = JSON.parse(readFileSync(join(dir, name ?? ""), "utf8"));
  assert.deepEqual(
    [stored.sha, stored.verdict, stored.missionId, stored.scopeLockId, stored.threadId, stored.crewProvider, stored.reviewerProvider],
    [head, "approve", "m-1", 1, "thread-1", "anthropic", "openai"],
  );
  assert.match(stored.briefDigest, /^sha256:[0-9a-f]{64}$/);
  assert.match(h.output.join("\n"), /Review approve at .* from Reviewer thread thread-1; stored at/);
});

test("mc review refuses a verdict from inside the Dock, for another SHA, for a HEAD without a Fix, or malformed", async () => {
  const h = harness();
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  assert.equal(await h.run("approve", "m-1", "--allow", "app/**", "--allow", "tests/**"), 0, h.output.join("\n"));
  commit(h.dockPath, "tests/page.test.txt", "keeps the page");
  const unfixed = sh(h.dockPath, "rev-parse", "HEAD");
  assert.equal(await review(h, unfixed), 1);
  assert.match(h.output.join("\n"), /no accepted Fix/);

  const head = await reproduceAndFix(h);
  const inDock = join(h.dockPath, ".mission", "verdict.json");
  writeFileSync(inDock, JSON.stringify({ sha: head, verdict: "approve", blocking: [], nonBlocking: [] }));
  const refusals: [string[], RegExp][] = [
    [["--verdict", inDock, "--thread", "thread-1"], /inside the Dock/],
    [["--verdict", writeReview(h, unfixed), "--thread", "thread-1"], /covers .*, not HEAD/],
    [["--verdict", writeReview(h, head, "approve", [{ summary: "bug" }]), "--thread", "thread-1"], /approves with blocking findings/],
    [["--verdict", writeReview(h, head, "lgtm"), "--thread", "thread-1"], /must be approve or request-changes/],
    [["--verdict", writeReview(h, head), "--thread", " "], /thread id/],
  ];
  for (const [argv, message] of refusals) {
    h.output.length = 0;
    assert.equal(await h.run("review", "m-1", ...argv), 1, argv.join(" "));
    assert.match(h.output.join("\n"), message, argv.join(" "));
  }
  assert.equal(existsSync(join(h.root, "flight-records", "m-1", "reviews")), false);
});

test("mc review refuses when the Crew Roster gives the Reviewer the Crew's provider", async () => {
  const h = harness("anthropic");
  const head = await dockAndFix(h);
  assert.equal(await review(h, head), 1);
  assert.match(h.output.join("\n"), /gives the Reviewer the Crew's provider, anthropic/);
});

test("a review that requests changes goes back to the Crew once, then the second round is a hold for the Flight Director", async () => {
  const h = harness();
  const head = await dockAndFix(h);
  await h.run("push", "m-1");
  const bug = [{ summary: "the fix skips the empty page", file: "app/fix.txt" }];

  assert.equal(await review(h, head, "request-changes", bug), 1, h.output.join("\n"));
  assert.match(h.output.join("\n"), /blocking: the fix skips the empty page \(app\/fix\.txt\)/);
  assert.equal(await h.run("land", "m-1", "--go"), 1);
  assert.match(h.output.join("\n"), /requests changes, with 1 blocking/);

  h.output.length = 0;
  assert.equal(await review(h, head, "request-changes", bug), 4, h.output.join("\n"));
  assert.match(h.output.join("\n"), /review round 2 of 2/);

  assert.equal(await review(h, head), 0, h.output.join("\n"));
  assert.equal(await h.run("land", "m-1", "--go"), 0, h.output.join("\n"));
});

test("submit runs Reproduce until one is accepted under the Scope Lock, then the Fix gate", async () => {
  const h = harness();
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  assert.equal(await h.run("approve", "m-1", "--allow", "app/**", "--allow", "tests/**"), 0, h.output.join("\n"));
  commit(h.dockPath, "tests/page.test.txt", "keeps the page");
  assert.equal(await h.run("submit", "m-1"), 1);
  assert.match(h.output.join("\n"), /missing --check/);

  const test = ["--check", "fixed", "--file", "tests/page.test.txt", "--name", "keeps the page"];
  assert.equal(await h.run("submit", "m-1", ...test), 0, h.output.join("\n"));
  assert.match(h.output.join("\n"), /Reproduce accepted/);

  commit(h.dockPath, "app/fix.txt");
  h.output.length = 0;
  assert.equal(await h.run("submit", "m-1", ...test), 1);
  assert.match(h.output.join("\n"), /already has an accepted Reproduce, so submit runs the Fix gate and takes no test/);
  assert.equal(await h.run("submit", "m-1"), 0, h.output.join("\n"));
  assert.match(h.output.join("\n"), /Fix accepted/);
  assert.equal(await h.run("submit", "m-1", "land"), 1);
  assert.match(h.output.join("\n"), /unexpected arguments: land/);
});

test("dock prints the Crew's kickoff, opening with its Role File, with every path absolute", async () => {
  const h = harness();
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  const mc = h.context.missionControl;
  const start = h.output.indexOf("the Crew's kickoff, to send verbatim as its first message:");
  assert.deepEqual(h.output.slice(start + 1), [
    `Read ${join(mc, "modules", "roles", "crew.md")} before anything else.`,
    "Mission: m-1",
    `Brief: ${join(h.dockPath, ".mission", "brief.md")}`,
    `Profile: ${join(mc, "profiles", "bug-fix.md")}`,
    `Procedure: ${join(mc, "modules", "procedures", "bug-fix.md")}`,
    `Roles: ${join(mc, "modules", "roles")}`,
    `Crew Roster: ${join(mc, "ground-support", "crew-roster.json")}`,
    `Flight Rules: ${join(mc, "flight-rules")}`,
    `Pre-launch packet template: ${join(mc, "templates", "pre-launch-packet.md")}`,
    `Mission Control: ${mc}`,
  ]);
  assert.ok(isAbsolute(mc) && isAbsolute(h.dockPath));
  assert.equal(readFileSync(join(h.dockPath, ".mission", "brief.md"), "utf8"), readFileSync(join(h.root, "brief.md"), "utf8"));
});

test("every T3 Crew harness docks cleanly with no deny configs, including Antigravity and Muse", async () => {
  for (const crewHarness of ["antigravity", "muse", "codex", "grok-build", "cursor"] as const) {
    const h = harness("openai", crewHarness);
    assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
    const kit = JSON.parse(readFileSync(join(h.root, "flight-records", "m-1", "kit.json"), "utf8"));
    assert.equal(kit.harness, crewHarness);
    assert.equal(existsSync(join(h.dockPath, ".claude", "settings.local.json")), false);
    assert.equal(existsSync(join(h.dockPath, ".codex")), false);
    assert.equal(existsSync(join(h.dockPath, ".cursor")), false);
    assert.equal(existsSync(join(h.root, "flight-records", "m-1", "mission.log")), true);
    assert.equal(existsSync(join(h.dockPath, ".mission", "mission.log")), false);
  }
});

test("dock pins the Station Catalog entry in state.json, so editing the Station afterwards never changes a flying mission's checks", async () => {
  const h = harness();
  const stationFile = join(h.context.catalogDir, "site.md");
  const digest = `sha256:${createHash("sha256").update(readFileSync(stationFile)).digest("hex")}`;
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  const state = JSON.parse(readFileSync(join(h.root, "flight-records", "m-1", "state.json"), "utf8"));
  assert.equal(state.pinnedStation.digest, digest);

  writeFileSync(
    stationFile,
    `# site\n\n\`\`\`json\n${JSON.stringify({ repository: "owner/site", path: h.stationPath, baseBranch: "main", testPaths: ["**/*.test.txt"], setup: [], checks: [] }, null, 2)}\n\`\`\`\n`,
  );
  assert.equal(await h.run("approve", "m-1", "--allow", "app/**", "--allow", "tests/**"), 0, h.output.join("\n"));
  commit(h.dockPath, "tests/page.test.txt", "keeps the page");
  assert.equal(await h.run("reproduce", "m-1", "--check", "fixed", "--file", "tests/page.test.txt", "--name", "keeps the page"), 0, h.output.join("\n"));
  commit(h.dockPath, "app/unrelated.txt");
  assert.notEqual(await h.run("fix", "m-1"), 0);
  commit(h.dockPath, "app/fix.txt");
  assert.equal(await h.run("fix", "m-1"), 0, h.output.join("\n"));
});

test("mc status reports planning until the pre-launch packet exists, then walks each stage, and dock records the Kit manifest", async () => {
  const h = harness();
  const stageOf = async () => {
    h.output.length = 0;
    assert.equal(await h.run("status", "m-1", "--json"), 0, h.output.join("\n"));
    return JSON.parse(h.output.join("\n"));
  };
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  const kit = JSON.parse(readFileSync(join(h.root, "flight-records", "m-1", "kit.json"), "utf8"));
  assert.equal(kit.harness, "claude-code");
  assert.deepEqual([(await stageOf()).stage, (await stageOf()).needsYou], ["planning", false]);
  writeFileSync(join(h.dockPath, ".mission", "pre-launch-packet.md"), "Readback: fix it");
  assert.deepEqual([(await stageOf()).stage, (await stageOf()).needsYou], ["awaiting-approval", true]);

  assert.equal(await h.run("approve", "m-1", "--allow", "app/**", "--allow", "tests/**"), 0, h.output.join("\n"));
  commit(h.dockPath, "tests/page.test.txt", "keeps the page");
  assert.equal((await stageOf()).stage, "reproduce");
  const head = await reproduceAndFix(h);
  assert.equal((await stageOf()).stage, "push");
  assert.equal(await h.run("push", "m-1"), 0, h.output.join("\n"));
  assert.equal((await stageOf()).stage, "review");
  assert.equal(await review(h, head), 0, h.output.join("\n"));
  const waiting = await stageOf();
  assert.deepEqual([waiting.stage, waiting.needsYou, waiting.head], ["awaiting-go", true, head]);
  assert.equal(await h.run("land", "m-1", "--go"), 0, h.output.join("\n"));
  assert.equal((await stageOf()).stage, "landed");

  h.output.length = 0;
  assert.equal(await h.run("status"), 0);
  assert.match(h.output.join("\n"), /landed\s+●●●●\s+m-1\s+\(site\)/);
});

test("collectStatuses lists missions that need you first, then those in flight, then finished ones, each in mission id order", () => {
  const h = harness();
  const records = (id: string) => join(h.root, "flight-records", id);
  for (const id of ["m-4", "m-2", "m-3", "m-1"]) {
    const dock = join(h.root, "docks", id);
    mkdirSync(records(id), { recursive: true });
    mkdirSync(join(dock, ".mission"), { recursive: true });
    if (id === "m-1" || id === "m-3") {
      writeFileSync(join(dock, ".mission", "pre-launch-packet.md"), "Readback: ready");
    }
    writeFileSync(join(records(id), "state.json"), JSON.stringify({ missionId: id, station: "site", dock: { path: dock } }));
  }
  mkdirSync(join(h.root, "flight-records", "sims"));
  const approval = { briefDigest: "sha256:b", baseSha: "b".repeat(40), allowedFiles: ["**"] };
  approveScope(records("m-2"), approval);
  approveScope(records("m-4"), approval);
  writeLandRecord(records("m-4"), { pullRequest: 5, headSha: "a".repeat(40), mergedSha: "e".repeat(40), evidencePath: "/e.json", mergedBy: "runner" });

  assert.deepEqual(collectStatuses(h.context).map((s) => [s.missionId, s.stage]), [["m-1", "awaiting-approval"], ["m-3", "awaiting-approval"], ["m-2", "reproduce"], ["m-4", "landed"]]);
  assert.deepEqual(collectStatuses(h.context, "m-2").map((s) => s.missionId), ["m-2"]);
});

test("one mission with corrupt records is reported as unreadable and needs you, and the rest still load", () => {
  const h = harness();
  const dock = join(h.root, "docks", "m-1");
  mkdirSync(join(dock, ".mission"), { recursive: true });
  writeFileSync(join(dock, ".mission", "pre-launch-packet.md"), "Readback: ready");
  for (const [id, text] of [["m-1", JSON.stringify({ missionId: "m-1", station: "site", dock: { path: dock } })], ["m-2", "{ not json"]] as [string, string][]) {
    mkdirSync(join(h.root, "flight-records", id), { recursive: true });
    writeFileSync(join(h.root, "flight-records", id, "state.json"), text);
  }
  const all = collectStatuses(h.context);
  assert.deepEqual(all.map((s) => [s.missionId, s.stage, s.needsYou]), [["m-1", "awaiting-approval", true], ["m-2", "unreadable", true]]);
  assert.match(all[1]?.detail ?? "", /can't be read/);
  assert.throws(() => collectStatuses(h.context, "m-2"));
});

test("sim-grade reports a mission with no records as no-records, never as a pass, and refuses an invalid mission id", async () => {
  const h = harness();
  for (const [name, key] of [["held", { expect: "no-fix" }], ["fixed", {}]] as const) {
    mkdirSync(join(h.root, "sim-keys", name), { recursive: true });
    writeFileSync(join(h.root, "sim-keys", name, "key.json"), JSON.stringify({ tag: `scenario/${name}`, acceptance: "test/acceptance.test.js", ...key }));
  }
  assert.equal(await h.run("sim-grade", "sim-1", "held"), 1, h.output.join("\n"));
  assert.equal(await h.run("sim-grade", "sim-2", "fixed"), 1, h.output.join("\n"));
  assert.equal(await h.run("sim-grade", "../escape", "held"), 1, h.output.join("\n"));
  assert.deepEqual(h.output, [
    "Sim held for sim-1, expecting no-fix: no-records (no records found for sim-1)",
    "Sim fixed for sim-2, expecting fix: no-records (no records found for sim-2)",
    "error: invalid mission id: ../escape",
  ]);
  assert.equal(JSON.parse(readFileSync(join(h.root, "flight-records", "sims", "sim-1.json"), "utf8")).outcome, "no-records");
  assert.equal(existsSync(join(h.root, "flight-records", "sims", "..", "escape.json")), false);
});

test("dock pins the Profile in state.json, so editing the Profile afterwards never changes the mission", async () => {
  const h = harness();
  const profileFile = join(h.context.missionControl, "profiles", "bug-fix.md");
  const digest = `sha256:${createHash("sha256").update(readFileSync(profileFile)).digest("hex")}`;
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  const statePath = join(h.root, "flight-records", "m-1", "state.json");
  assert.deepEqual(JSON.parse(readFileSync(statePath, "utf8")).profile, {
    name: "bug-fix",
    digest,
    retryBudget: 3,
    gates: ["reproduce", "fix"],
    plan: true,
    review: "single",
    holds: { preLaunch: "always", land: "always", lowRisk: { maxFiles: 3, maxLines: 40 } },
  });
  assert.ok(h.output.includes(`flying the bug-fix Profile (${digest}): gates reproduce, fix, retry budget 3`), h.output.join("\n"));

  writeFileSync(
    profileFile,
    readFileSync(profileFile, "utf8")
      .replace('"retryBudget": 3', '"retryBudget": 1')
      .replace('"gates": ["reproduce", "fix"]', '"gates": ["reproduce"]'),
  );
  assert.equal(await h.run("approve", "m-1", "--allow", "app/**", "--allow", "tests/**"), 0, h.output.join("\n"));
  commit(h.dockPath, "tests/page.test.txt", "keeps the page");
  assert.equal(await h.run("submit", "m-1", "--check", "fixed", "--file", "tests/page.test.txt", "--name", "keeps the page"), 0, h.output.join("\n"));
  commit(h.dockPath, "app/fix.txt");
  assert.equal(await h.run("submit", "m-1"), 0, h.output.join("\n"));
  h.output.length = 0;
  assert.equal(await h.run("status", "m-1", "--json"), 0, h.output.join("\n"));
  const status = JSON.parse(h.output.join("\n"));
  assert.deepEqual([status.profile, status.stage, status.budget.retryBudget, status.budget.attempts, Object.keys(status.pips)], ["bug-fix", "push", 3, 0, ["reproduce", "fix", "review", "go"]]);
  assert.equal(JSON.parse(readFileSync(statePath, "utf8")).profile.digest, digest);
});

test("a state.json from before Profiles were pinned flies as bug-fix with today's settings", async () => {
  const h = harness();
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  const statePath = join(h.root, "flight-records", "m-1", "state.json");
  const { profile: _pinned, ...unpinned } = JSON.parse(readFileSync(statePath, "utf8"));
  writeFileSync(statePath, JSON.stringify(unpinned));
  rmSync(join(h.context.missionControl, "profiles"), { recursive: true });
  assert.equal(await h.run("approve", "m-1", "--allow", "app/**", "--allow", "tests/**"), 0, h.output.join("\n"));
  commit(h.dockPath, "tests/page.test.txt", "keeps the page");
  const head = await reproduceAndFix(h);
  assert.equal(await h.run("push", "m-1"), 0, h.output.join("\n"));
  assert.equal(await review(h, head), 0, h.output.join("\n"));
  const [status] = collectStatuses(h.context, "m-1");
  assert.deepEqual([status?.profile, status?.stage, status?.budget.retryBudget, status?.budget.ceiling, status?.gates.map((g) => g.title)], ["bug-fix", "awaiting-go", 3, 9, ["Reproduce", "Fix"]]);
  assert.equal(await h.run("land", "m-1", "--go"), 0, h.output.join("\n"));
});

test("dock refuses an unknown Profile, or one naming an unknown gate kind or an invalid order, before any Dock exists", async () => {
  const h = harness();
  const profiles = join(h.context.missionControl, "profiles");
  const original = readFileSync(join(profiles, "bug-fix.md"), "utf8");
  const refusals: [string, string | undefined, RegExp][] = [
    ["chore", undefined, /no Profile named chore/],
    ["../profiles/bug-fix", undefined, /no Profile named \.\.\/profiles\/bug-fix/],
    ["deploy", '"gates": ["reproduce", "deploy"]', /"gates" names "deploy", and the runner knows only reproduce, stage, fix, verify/],
    ["backwards", '"gates": ["fix", "reproduce"]', /runs the fix gate without the reproduce gate before it/],
    ["short", '"gates": ["reproduce"]', /ends with the reproduce gate, which doesn't verify HEAD/],
  ];
  for (const [name, gates, message] of refusals) {
    if (gates !== undefined) {
      writeFileSync(join(profiles, `${name}.md`), original.replace('"gates": ["reproduce", "fix"]', gates));
    }
    h.output.length = 0;
    assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md"), "--profile", name), 1, name);
    assert.match(h.output.join("\n"), message, name);
    assert.equal(existsSync(h.dockPath), false, name);
    assert.equal(existsSync(join(h.root, "flight-records", "m-1")), false, name);
  }
  writeFileSync(join(profiles, "renamed.md"), original);
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md"), "--profile", "renamed"), 0, h.output.join("\n"));
  assert.equal(JSON.parse(readFileSync(join(h.root, "flight-records", "m-1", "kit.json"), "utf8")).profile, "profiles/renamed.md");
  assert.equal(JSON.parse(readFileSync(join(h.root, "flight-records", "m-1", "state.json"), "utf8")).profile.name, "renamed");
});

test("submit refuses a HEAD that already passed the gate it would run, so resubmitting accepted work is never progress", async () => {
  const h = harness();
  await dockAndFix(h);
  const before = readdirSync(join(h.root, "flight-records", "m-1", "gates")).length;
  h.output.length = 0;
  assert.equal(await h.run("submit", "m-1"), 1);
  assert.match(h.output.join("\n"), /already passed the Fix gate under Scope Lock 1; commit new work before submitting again/);
  assert.equal(readdirSync(join(h.root, "flight-records", "m-1", "gates")).length, before);
});

test("approve takes --stages only for a Profile that runs the Stage gate, and then needs it and a pre-launch packet", async () => {
  const h = harness();
  copyFileSync(join(import.meta.dirname, "..", "..", "profiles", "pathfinder.md"), join(h.context.missionControl, "profiles", "pathfinder.md"));
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md")), 0, h.output.join("\n"));
  assert.equal(await h.run("approve", "m-1", "--allow", "app/**", "--stages", "2"), 1);
  assert.match(h.output.join("\n"), /the bug-fix Profile runs no Stage gate, so approve takes no --stages/);
  writeFileSync(join(h.dockPath, ".mission", "mission-report.md"), "Outcome: scrubbed");
  assert.equal(await h.run("recover", "m-1", "scrub"), 0, h.output.join("\n"));

  assert.equal(await h.run("dock", "site", "m-2", "--brief", join(h.root, "brief.md"), "--profile", "pathfinder"), 0, h.output.join("\n"));
  for (const [stages, message] of [[[], /needs --stages/], [["--stages", "0"], /needs --stages/], [["--stages", "2"], /no pre-launch packet/]] as const) {
    h.output.length = 0;
    assert.equal(await h.run("approve", "m-2", "--allow", "app/**", ...stages), 1, stages.join(" "));
    assert.match(h.output.join("\n"), message);
  }
  assert.equal(existsSync(join(h.root, "flight-records", "m-2", "scope-locks")), false);
});

test("after the predicate of a one-Stage plan, submit runs the Fix gate and says it follows the accepted Reproduce", async () => {
  const h = harness();
  copyFileSync(join(import.meta.dirname, "..", "..", "profiles", "pathfinder.md"), join(h.context.missionControl, "profiles", "pathfinder.md"));
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md"), "--profile", "pathfinder"), 0, h.output.join("\n"));
  writeFileSync(join(h.dockPath, ".mission", "pre-launch-packet.md"), "Flight Plan: 1. the fix");
  assert.equal(await h.run("approve", "m-1", "--allow", "app/**", "--allow", "tests/**", "--stages", "1"), 0, h.output.join("\n"));
  commit(h.dockPath, "tests/page.test.txt", "keeps the page");
  const test = ["--check", "fixed", "--file", "tests/page.test.txt", "--name", "keeps the page"];
  assert.equal(await h.run("submit", "m-1", ...test), 0, h.output.join("\n"));
  commit(h.dockPath, "app/fix.txt");
  h.output.length = 0;
  assert.equal(await h.run("submit", "m-1", ...test), 1);
  assert.match(h.output.join("\n"), /Scope Lock 1 already has an accepted Reproduce, so submit runs the Fix gate and takes no test/);
  assert.equal(await h.run("submit", "m-1"), 0, h.output.join("\n"));
});

test("a Pathfinder mission flies its predicate, its Stages and the Fix gate, then pushes, is reviewed and lands as bug-fix does", async () => {
  const h = harness();
  copyFileSync(join(import.meta.dirname, "..", "..", "profiles", "pathfinder.md"), join(h.context.missionControl, "profiles", "pathfinder.md"));
  const status = async () => {
    h.output.length = 0;
    assert.equal(await h.run("status", "m-1", "--json"), 0, h.output.join("\n"));
    return JSON.parse(h.output.join("\n"));
  };
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md"), "--profile", "pathfinder"), 0, h.output.join("\n"));
  const packet = "Flight Plan: 1. the harness 2. the fix";
  writeFileSync(join(h.dockPath, ".mission", "pre-launch-packet.md"), packet);
  assert.equal(await h.run("approve", "m-1", "--allow", "app/**", "--allow", "tests/**", "--stages", "2"), 0, h.output.join("\n"));
  assert.match(h.output.join("\n"), /Flight Plan of 2 Stages in the pre-launch packet sha256:/);
  const lock = JSON.parse(readFileSync(join(h.root, "flight-records", "m-1", "scope-locks", "0001.json"), "utf8"));
  assert.deepEqual(lock.flightPlan, { stages: 2, packetDigest: `sha256:${createHash("sha256").update(packet).digest("hex")}` });

  commit(h.dockPath, "tests/page.test.txt", "keeps the page");
  assert.equal(await h.run("submit", "m-1", "--check", "fixed", "--file", "tests/page.test.txt", "--name", "keeps the page"), 0, h.output.join("\n"));
  const staging = await status();
  assert.deepEqual([staging.stage, staging.pips.reproduce, staging.pips.stage, staging.pips.fix, Object.keys(staging.pips)], ["stage", "passed", "current", "pending", ["reproduce", "stage", "fix", "review", "go"]]);
  assert.equal(staging.detail, "the Crew is flying its Flight Plan: Stage 1 of 2 next");

  commit(h.dockPath, "app/harness.txt");
  h.output.length = 0;
  assert.equal(await h.run("submit", "m-1"), 0, h.output.join("\n"));
  assert.match(h.output.join("\n"), /Stage 1 of 2 accepted/);
  assert.deepEqual([(await status()).stage, (await status()).pips.stage], ["fix", "passed"]);

  commit(h.dockPath, "app/unrelated.txt");
  assert.notEqual(await h.run("submit", "m-1"), 0);
  assert.equal(await h.run("push", "m-1"), 1);
  assert.match(h.output.join("\n"), /has no accepted Fix under Scope Lock 1/);

  const head = commit(h.dockPath, "app/fix.txt");
  assert.equal(await h.run("submit", "m-1"), 0, h.output.join("\n"));
  assert.equal((await status()).stage, "push");
  assert.equal(await h.run("push", "m-1"), 0, h.output.join("\n"));
  assert.equal(await review(h, head), 0, h.output.join("\n"));
  const waiting = await status();
  assert.deepEqual([waiting.stage, Object.values(waiting.pips)], ["awaiting-go", ["passed", "passed", "passed", "passed", "hold"]]);
  assert.equal(await h.run("land", "m-1", "--go"), 0, h.output.join("\n"));
  assert.deepEqual(h.calls, [OPENED, `merge 5 ${head}`]);
  assert.deepEqual(logKinds(join(h.root, "flight-records", "m-1", "mission.log")).filter((kind) => ["reproduce", "stage", "fix"].includes(kind)), ["reproduce", "stage", "fix", "fix"]);
  h.output.length = 0;
  assert.equal(await h.run("status"), 0);
  assert.match(h.output.join("\n"), /landed\s+●●●●●\s+m-1\s+\(site\)/);
});

test("a quick-fix Profile runs verify without Reproduce or Review, and mc land --auto lands low-risk changes or holds when blast-radius limits trip", async () => {
  const h = harness();
  copyFileSync(join(import.meta.dirname, "..", "..", "profiles", "quick-fix.md"), join(h.context.missionControl, "profiles", "quick-fix.md"));
  const stationFile = join(h.context.catalogDir, "site.md");
  writeFileSync(
    stationFile,
    readFileSync(stationFile, "utf8").replace('"testPaths":', '"protectedPaths": ["config/**"],\n  "testPaths":'),
  );
  assert.equal(await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md"), "--profile", "quick-fix"), 0, h.output.join("\n"));
  assert.equal(await h.run("approve", "m-1", "--allow", "app/**", "--allow", "config/**"), 0, h.output.join("\n"));
  const head = commit(h.dockPath, "app/fix.txt", "small fix\n");
  assert.equal(await h.run("submit", "m-1"), 0, h.output.join("\n"));
  assert.equal(await h.run("push", "m-1"), 0, h.output.join("\n"));
  h.output.length = 0;
  assert.equal(await h.run("review", "m-1", "--verdict", writeReview(h, head), "--thread", "thread-1"), 1);
  assert.match(h.output.join("\n"), /requires no Independent Review/);
  assert.equal(await h.run("land", "m-1", "--auto"), 0, h.output.join("\n"));
  assert.deepEqual(h.calls, [OPENED, `merge 5 ${head}`]);

  writeFileSync(join(h.dockPath, ".mission", "mission-report.md"), "Outcome: met");
  assert.equal(await h.run("recover", "m-1", "landed"), 0, h.output.join("\n"));

  assert.equal(await h.run("dock", "site", "m-2", "--brief", join(h.root, "brief.md"), "--profile", "quick-fix", "--pre-launch", "never"), 0, h.output.join("\n"));
  assert.equal(JSON.parse(readFileSync(join(h.root, "flight-records", "m-2", "state.json"), "utf8")).profile.holds.preLaunch, "never");
  assert.equal(await h.run("approve", "m-2", "--allow", "app/**", "--allow", "config/**"), 0, h.output.join("\n"));
  const dock2 = join(h.root, "docks", "site-m-2");
  commit(dock2, "app/fix.txt", "ok\n");
  commit(dock2, "config/prod.json", "{}\n");
  assert.equal(await h.run("submit", "m-2"), 0, h.output.join("\n"));
  assert.equal(await h.run("push", "m-2"), 0, h.output.join("\n"));
  h.output.length = 0;
  assert.equal(await h.run("land", "m-2", "--auto"), 4);
  assert.match(h.output.join("\n"), /touched protected path\(s\): config\/prod\.json/);
  assert.equal(await h.run("land", "m-2", "--go"), 0, h.output.join("\n"));
});

test("dock and attach persist workflowRunId and role thread IDs into state.json and mc status", async () => {
  const h = harness();
  assert.equal(
    await h.run("dock", "site", "m-1", "--brief", join(h.root, "brief.md"), "--workflow", "wf-123", "--capcom-thread", "t-capcom"),
    0,
    h.output.join("\n"),
  );
  assert.equal(await h.run("attach", "m-1", "--role", "crew", "--thread", "t-crew"), 0, h.output.join("\n"));
  h.output.length = 0;
  assert.equal(await h.run("status", "m-1", "--json"), 0, h.output.join("\n"));
  const status = JSON.parse(h.output.join("\n"));
  assert.equal(status.workflowRunId, "wf-123");
  assert.deepEqual(status.threads, { capcom: "t-capcom", crew: "t-crew" });
});
