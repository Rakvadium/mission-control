import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fakeGh, makeStation, sh } from "../runner/test-station.ts";
import { attachStation, type ChecklistItem, commissionStation, githubRepos, inspectStation, mergeCatalogUpdate, remoteRepository } from "./commission.ts";
import { fixtureRepo } from "./fixture.ts";
import { ItemError } from "./items.ts";

const PROTECTED = JSON.stringify({
  required_status_checks: { contexts: ["check"], checks: [{ context: "check" }, { context: "secret-scan" }] },
  required_pull_request_reviews: { required_approving_review_count: 0 },
  enforce_admins: { enabled: true },
});

function withTool(env: Record<string, string>, name: string, script: string): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), "fake-tool-"));
  const js = join(dir, `${name}.cjs`);
  writeFileSync(js, script);
  if (process.platform === "win32") {
    writeFileSync(join(dir, `${name}.cmd`), `@"${process.execPath}" "${js}" %*\r\n`);
  } else {
    writeFileSync(join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
    chmodSync(join(dir, name), 0o755);
  }
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  return { ...env, [key]: `${dir}${delimiter}${env[key] ?? ""}` };
}

const withGitleaks = (env: Record<string, string>): Record<string, string> => withTool(env, "gitleaks", `process.stdout.write("8.30.0\\n");`);

function ready(files: Record<string, string> = { ".github/workflows/check.yml": "on: pull_request\n", ".agents/skills/verify-site/SKILL.md": "# Verify site\n" }): string {
  const { origin, stationPath } = makeStation({ "a.txt": "a", ...files });
  sh(stationPath, "config", "remote.origin.url", "git@github.com:owner/site.git");
  sh(stationPath, "config", `url.${origin.replace(/\\/g, "/")}.insteadOf`, "git@github.com:owner/site.git");
  writeFileSync(join(stationPath, ".git", "hooks", "pre-push"), "#!/bin/sh\nexec gitleaks git --no-banner .\n");
  chmodSync(join(stationPath, ".git", "hooks", "pre-push"), 0o755);
  return stationPath;
}

const FULL = {
  testPaths: ["test/**/*.test.js"],
  checks: [
    { name: "lint", argv: ["npm", "run", "lint"], timeoutMs: 1000 },
    { name: "unit", argv: ["npm", "test"], timeoutMs: 1000, cases: ["node", "case.mjs"] },
  ],
};

function catalog(stationPath: string, overrides: Record<string, unknown> = {}, newline = "\n"): string {
  const root = fixtureRepo();
  const config = { repository: "owner/site", path: stationPath, baseBranch: "main", env: [], setup: [], ...FULL, ...overrides };
  const text = `# site\n\nThe site.\n\n**Commissioned:** No.\n\n\`\`\`json\n${JSON.stringify(config, null, 2)}\n\`\`\`\n\n## Commissioning\n\n1. Clone it.\n`;
  writeFileSync(join(root, "stations", "site.md"), text.replace(/\n/g, newline));
  return root;
}

const byId = (list: readonly ChecklistItem[]): Record<string, ChecklistItem> => Object.fromEntries(list.map((item) => [item.id, item]));

test("a Station that meets every requirement passes all seven checks, and asks gh for the base branch's protection", async () => {
  const stationPath = ready();
  const gh = fakeGh(`process.stdout.write(${JSON.stringify(PROTECTED)});`);
  const list = await inspectStation(catalog(stationPath), "site", withGitleaks(gh.env));
  assert.deepEqual(list.map((item) => item.id), ["repository", "base-branch", "branch-protection", "ci-workflow", "secret-scan", "verify-skill", "catalog-entry"]);
  for (const item of list) assert.equal(item.ok, true, `${item.id}: ${item.detail}`);
  const checks = byId(list);
  assert.match(checks["branch-protection"]!.detail, /required checks: check, secret-scan/);
  assert.match(checks["ci-workflow"]!.detail, /check\.yml/);
  assert.match(checks["verify-skill"]!.detail, /verify-site\/SKILL\.md/);
  assert.deepEqual(gh.calls(), [["api", "repos/owner/site/branches/main/protection"]]);
  for (const item of list) assert.ok(item.label && item.fix, item.id);
});

test("branch protection fails with what is missing, when the branch is unprotected, and when gh is not signed in", async () => {
  const root = catalog(ready());
  const loose = fakeGh(`process.stdout.write(${JSON.stringify(JSON.stringify({ enforce_admins: { enabled: false }, required_status_checks: { contexts: [], checks: [] } }))});`);
  const partial = byId(await inspectStation(root, "site", withGitleaks(loose.env)))["branch-protection"]!;
  assert.equal(partial.ok, false);
  assert.equal(partial.detail, "pull requests are not required; administrators are not included; no status check is required");

  const unprotected = fakeGh(`process.stderr.write("gh: Branch not protected (HTTP 404)\\n");process.exit(1);`);
  const missing = byId(await inspectStation(root, "site", withGitleaks(unprotected.env)))["branch-protection"]!;
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /main is not protected: gh: Branch not protected/);
  assert.match(missing.fix, /require a pull request/);

  const signedOut = fakeGh(`process.stderr.write("To get started with GitHub CLI, please run:  gh auth login\\n");process.exit(4);`);
  const auth = byId(await inspectStation(root, "site", withGitleaks(signedOut.env)))["branch-protection"]!;
  assert.equal(auth.ok, false);
  assert.match(auth.detail, /^gh is not signed in/);
  assert.match(auth.fix, /gh auth login/);
});

test("with an empty PATH, gh and gitleaks are both reported missing instead of crashing", async () => {
  const list = byId(await inspectStation(catalog(ready()), "site", { PATH: "" }));
  assert.equal(list["branch-protection"]!.ok, false);
  assert.equal(list["branch-protection"]!.detail, "gh is not installed or not on the PATH");
  assert.equal(list["secret-scan"]!.ok, false);
  assert.match(list["secret-scan"]!.detail, /gitleaks is not on the PATH/);
});

test("a bare clone fails the workflow, hook and skill checks, and a thin entry fails the Catalog check", async () => {
  const stationPath = ready({});
  writeFileSync(join(stationPath, ".git", "hooks", "pre-push"), "#!/bin/sh\nexit 0\n");
  const gh = fakeGh(`process.stdout.write(${JSON.stringify(PROTECTED)});`);
  const list = byId(await inspectStation(catalog(stationPath, { checks: [{ name: "lint", argv: ["npm", "run", "lint"], timeoutMs: 1000 }], testPaths: [] }), "site", withGitleaks(gh.env)));
  assert.equal(list.repository!.ok, true);
  assert.equal(list["base-branch"]!.ok, true);
  assert.deepEqual([list["ci-workflow"]!.ok, list["ci-workflow"]!.detail], [false, "origin/main has no workflow under .github/workflows/"]);
  assert.deepEqual([list["secret-scan"]!.ok, list["secret-scan"]!.detail], [false, ".git/hooks/pre-push does not run gitleaks"]);
  assert.equal(list["verify-skill"]!.ok, false);
  assert.deepEqual([list["catalog-entry"]!.ok, list["catalog-entry"]!.detail], [false, "the entry has no check with a cases command, lists no testPaths"]);
});

test("the clone checks fail on a mismatched origin, an unknown base branch and a missing path", async () => {
  const stationPath = ready();
  const gh = fakeGh(`process.stdout.write(${JSON.stringify(PROTECTED)});`);
  const env = withGitleaks(gh.env);
  const mismatch = byId(await inspectStation(catalog(stationPath, { repository: "owner/other", baseBranch: "trunk" }), "site", env));
  assert.equal(mismatch.repository!.detail, "origin is owner/site, but the Catalog entry says owner/other");
  assert.equal(mismatch["base-branch"]!.ok, false);
  assert.match(mismatch["base-branch"]!.detail, /origin has no branch named trunk/);

  const gone = byId(await inspectStation(catalog(join(stationPath, "nowhere")), "site", env));
  assert.match(gone.repository!.detail, /does not exist$/);
  assert.match(gone["base-branch"]!.detail, /^needs the local clone first/);
  assert.match(gone["verify-skill"]!.detail, /^needs the local clone first/);
  await assert.rejects(inspectStation(catalog(stationPath), "nobody", env), ItemError);
  await assert.rejects(inspectStation(catalog(stationPath), "../AGENTS", env), ItemError);
});

test("origin URLs match in https and ssh forms", () => {
  for (const url of ["https://github.com/Owner/site.git", "https://github.com/Owner/site", "git@github.com:Owner/site.git", "ssh://git@github.com/Owner/site.git", "https://github.com/Owner/site/"]) {
    assert.equal(remoteRepository(url), "Owner/site", url);
  }
  for (const url of ["C:/repos/site.git", "https://notgithub.com/Owner/site.git", "/tmp/github.com/Owner/site"]) {
    assert.equal(remoteRepository(url), undefined, url);
  }
});

test("a branch name with a slash is encoded for gh, and a repository with dot segments is refused", async () => {
  const stationPath = ready();
  const gh = fakeGh(`process.stdout.write(${JSON.stringify(PROTECTED)});`);
  await inspectStation(catalog(stationPath, { baseBranch: "release/1.0" }), "site", withGitleaks(gh.env));
  assert.deepEqual(gh.calls(), [["api", "repos/owner/site/branches/release%2F1.0/protection"]]);
  for (const repository of ["../site", "owner/..", "./x"]) {
    const list = byId(await inspectStation(catalog(stationPath, { repository }), "site", withGitleaks(gh.env)));
    assert.equal(list["branch-protection"]!.ok, false, repository);
  }
});

test("a pre-push hook git would skip, because it isn't executable, fails the secret scan off Windows", { skip: process.platform === "win32" }, async () => {
  const stationPath = ready();
  chmodSync(join(stationPath, ".git", "hooks", "pre-push"), 0o644);
  const gh = fakeGh(`process.stdout.write(${JSON.stringify(PROTECTED)});`);
  const list = byId(await inspectStation(catalog(stationPath), "site", withGitleaks(gh.env)));
  assert.equal(list["secret-scan"]!.ok, false);
});

test("attach writes a not-commissioned skeleton with the path, repository and origin's default branch, then returns the checklist", async () => {
  const stationPath = ready();
  sh(stationPath, "update-ref", "refs/remotes/origin/trunk", "HEAD");
  sh(stationPath, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  const root = fixtureRepo();
  const gh = fakeGh(`process.stdout.write(${JSON.stringify(PROTECTED)});`);
  const out = await attachStation(root, { name: "site", path: stationPath, repository: "owner/site" }, withGitleaks(gh.env));
  assert.deepEqual([out.id, out.path], ["station:site", "stations/site.md"]);
  const block = JSON.stringify({ repository: "owner/site", path: stationPath, baseBranch: "trunk", env: [], testPaths: [], setup: [], checks: [] }, null, 2);
  assert.equal(readFileSync(join(root, "stations", "site.md"), "utf8"), `# site\n\nOne line on what this Station is.\n\n**Commissioned:** No.\n\nThe runner reads this block.\n\n\`\`\`json\n${block}\n\`\`\`\n\n## Commissioning\n\n1. \n`);
  const list = byId(out.checklist);
  assert.equal(list.repository!.ok, true);
  assert.equal(list["catalog-entry"]!.ok, false);
});

test("attach refuses an existing or unsafe name, a bad repository and a relative path, and writes nothing", async () => {
  const root = fixtureRepo();
  const stationPath = ready();
  const env = { PATH: "" };
  await assert.rejects(attachStation(root, { name: "plain", path: stationPath, repository: "owner/site" }, env), /already exists/);
  for (const name of ["../escape", "Bad Name", "", "a--b"]) {
    await assert.rejects(attachStation(root, { name, path: stationPath, repository: "owner/site" }, env), ItemError, name);
  }
  for (const repository of ["not a repo", "-u/site", "../site"]) {
    await assert.rejects(attachStation(root, { name: "fresh", path: stationPath, repository }, env), /owner\/name/, repository);
  }
  await assert.rejects(attachStation(root, { name: "fresh", path: "relative/site", repository: "owner/site" }, env), /must be absolute/);
  assert.equal(existsSync(join(root, "stations", "fresh.md")), false);
  assert.equal(existsSync(join(root, "escape.md")), false);
});

test("attach clones the repository with gh when the path doesn't exist yet, then writes the entry", async () => {
  const root = fixtureRepo();
  const path = join(mkdtempSync(join(tmpdir(), "clone-into-")), "site");
  const gh = fakeGh(`if(a[0]==="repo"&&a[1]==="clone"){fs.mkdirSync(a[3],{recursive:true});require("child_process").execFileSync("git",["init","-q",a[3]]);}`);
  const out = await attachStation(root, { name: "site", path, repository: "owner/site" }, gh.env);
  assert.deepEqual(gh.calls()[0], ["repo", "clone", "owner/site", path]);
  assert.equal(out.path, "stations/site.md");
  assert.equal(existsSync(join(path, ".git")), true);
  assert.match(readFileSync(join(root, "stations", "site.md"), "utf8"), /"baseBranch": "main"/);
});

test("attach never clones over an existing path, and a failed clone says why and writes nothing", async () => {
  const root = fixtureRepo();
  const stationPath = ready();
  const gh = fakeGh(`if(a[1]==="clone"){process.stderr.write("GraphQL: Could not resolve to a Repository\\n");process.exit(1);}`);
  await attachStation(root, { name: "site", path: stationPath, repository: "owner/site" }, gh.env);
  assert.equal(gh.calls().some((call) => call[1] === "clone"), false);
  const missing = join(dirname(stationPath), "not-yet");
  await assert.rejects(attachStation(root, { name: "other", path: missing, repository: "owner/nope" }, gh.env), (error: Error) => error instanceof ItemError && error.message === `couldn't clone owner/nope into ${missing}: GraphQL: Could not resolve to a Repository`);
  assert.equal(existsSync(join(root, "stations", "other.md")), false);
  assert.equal(existsSync(missing), false);
});

test("the GitHub picker lists unarchived repositories not yet in the Catalog or Mission Control itself, with a Station name and a path beside Mission Control", async () => {
  const root = fixtureRepo();
  sh(root, "init", "-q");
  sh(root, "remote", "add", "origin", "https://github.com/Owner/Mission-Control.git");
  writeFileSync(join(root, "stations", "site.md"), `# site\n\nThe site.\n\n**Commissioned:** No.\n\n\`\`\`json\n${JSON.stringify({ repository: "Owner/Site" })}\n\`\`\`\n`);
  const listed = [
    { nameWithOwner: "owner/site", description: "attached already", visibility: "PUBLIC", isArchived: false },
    { nameWithOwner: "owner/old", description: "", visibility: "PUBLIC", isArchived: true },
    { nameWithOwner: "owner/mission-control", description: "home", visibility: "PUBLIC", isArchived: false },
    { nameWithOwner: "owner/My.Docs_Site", description: "Docs", visibility: "PRIVATE", isArchived: false },
    { nameWithOwner: "owner/empty", description: null, visibility: "PUBLIC", isArchived: false },
  ];
  const gh = fakeGh(`process.stdout.write(${JSON.stringify(JSON.stringify(listed))});`);
  assert.deepEqual(await githubRepos(root, gh.env), [
    { repository: "owner/My.Docs_Site", station: "my-docs-site", path: join(dirname(root), "My.Docs_Site"), description: "Docs", visibility: "private" },
    { repository: "owner/empty", station: "empty", path: join(dirname(root), "empty"), description: "", visibility: "public" },
  ]);
  assert.deepEqual(gh.calls(), [["repo", "list", "--limit", "200", "--json", "nameWithOwner,description,visibility,isArchived"]]);
  const signedOut = fakeGh(`process.stderr.write("To get started with GitHub CLI, please run:  gh auth login\\n");process.exit(4);`);
  await assert.rejects(githubRepos(root, signedOut.env), /couldn't list your GitHub repositories: To get started/);
});

test("commission refuses while any check fails and leaves the entry byte for byte", async () => {
  const root = catalog(ready());
  const file = join(root, "stations", "site.md");
  const before = readFileSync(file, "utf8");
  const out = await commissionStation(root, "site", { PATH: "" });
  assert.equal(out.commissioned, false);
  assert.ok(!out.commissioned && out.failing.some((item) => item.id === "secret-scan"));
  assert.match(out.commissioned ? "" : out.error, /^not commissioned: /);
  assert.equal(readFileSync(file, "utf8"), before);
});

test("commission rewrites only the Commissioned line once every check passes, keeping CRLF, and refuses a second time", async () => {
  const root = catalog(ready(), {}, "\r\n");
  const file = join(root, "stations", "site.md");
  const before = readFileSync(file, "utf8");
  const gh = fakeGh(`process.stdout.write(${JSON.stringify(PROTECTED)});`);
  const env = withGitleaks(gh.env);
  const out = await commissionStation(root, "site", env, new Date(2026, 10, 28, 23, 30));
  assert.equal(out.commissioned, true);
  assert.ok(out.commissioned && out.on === "2026-11-28");
  assert.equal(readFileSync(file, "utf8"), before.replace("**Commissioned:** No.", "**Commissioned:** Yes, on 2026-11-28."));
  await assert.rejects(commissionStation(root, "site", env), /already commissioned/);
});

test("mergeCatalogUpdate updates runner fields while preserving repository, path, baseBranch, skyport design, and CRLF", () => {
  const before = [
    "# site",
    "",
    "Site notes.",
    "",
    "**Commissioned:** No.",
    "",
    "```json",
    JSON.stringify({
      repository: "owner/site",
      path: "C:\\repos\\site",
      baseBranch: "dev",
      env: [],
      testPaths: [],
      setup: [],
      checks: [],
      skyport: { style: "swirl", palette: 5, ring: false, moon: false },
    }, null, 2),
    "```",
    "",
    "## Commissioning",
    "",
  ].join("\r\n");
  const after = mergeCatalogUpdate(before, {
    env: ["CHROME"],
    testPaths: ["tests/**"],
    setup: [{ name: "install", argv: ["bun", "install"], timeoutMs: 60000 }],
    checks: [
      { name: "lint", argv: ["bun", "run", "lint"], timeoutMs: 60000, cases: null },
      { name: "unit", argv: ["bun", "test"], timeoutMs: 60000, cases: ["bun", "scripts/test-case.ts"] },
    ],
  });
  assert.ok(after.includes("\r\n"));
  const parsed = JSON.parse(/```json\r\n([\s\S]*?)\r\n```/.exec(after)![1]!) as Record<string, unknown>;
  assert.equal(parsed.repository, "owner/site");
  assert.equal(parsed.path, "C:\\repos\\site");
  assert.equal(parsed.baseBranch, "dev");
  assert.deepEqual(parsed.skyport, { style: "swirl", palette: 5, ring: false, moon: false });
  assert.deepEqual(parsed.env, ["CHROME"]);
  assert.deepEqual(parsed.testPaths, ["tests/**"]);
  assert.deepEqual(parsed.checks, [
    { name: "lint", argv: ["bun", "run", "lint"], timeoutMs: 60000 },
    { name: "unit", argv: ["bun", "test"], timeoutMs: 60000, cases: ["bun", "scripts/test-case.ts"] },
  ]);
});
