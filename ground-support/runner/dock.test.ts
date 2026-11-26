import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDock, DockRefused, type DockRequest, removeDock } from "./dock.ts";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function commit(repo: string, file: string): string {
  writeFileSync(join(repo, file), file);
  git(repo, "add", file);
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", file);
  return git(repo, "rev-parse", "HEAD");
}

function station(): { request: (missionId: string) => DockRequest; origin: string; stationPath: string } {
  const root = mkdtempSync(join(tmpdir(), "dock-test-"));
  const origin = join(root, "origin");
  const seed = join(root, "seed");
  const stationPath = join(root, "station");
  mkdirSync(seed);
  git(seed, "init", "-q", "-b", "main");
  commit(seed, "a.txt");
  git(root, "clone", "-q", "--bare", seed, origin);
  git(root, "clone", "-q", origin, stationPath);
  return {
    origin,
    stationPath,
    request: (missionId) => ({
      missionId,
      station: "site",
      stationPath,
      baseBranch: "main",
      docksRoot: join(root, "docks"),
    }),
  };
}

test("a Dock is a worktree on the mission branch at the base SHA, with .mission/ kept out of git", () => {
  const s = station();
  const dock = createDock(s.request("m-1"));

  assert.equal(git(dock.path, "rev-parse", "--abbrev-ref", "HEAD"), "mission/m-1");
  assert.equal(git(dock.path, "rev-parse", "HEAD"), dock.baseSha);
  mkdirSync(join(dock.path, ".mission"));
  writeFileSync(join(dock.path, ".mission", "state.json"), "{}");
  assert.equal(git(dock.path, "status", "--porcelain"), "");
});

test("the base SHA comes from the remote, even when the local base branch is behind", () => {
  const s = station();
  const pusher = join(s.origin, "..", "pusher");
  git(join(s.origin, ".."), "clone", "-q", s.origin, pusher);
  const newer = commit(pusher, "b.txt");
  git(pusher, "push", "-q", "origin", "main");

  const dock = createDock(s.request("m-1"));

  assert.equal(dock.baseSha, newer);
});

test("a second mission can't dock at a locked Station until the first undocks", () => {
  const s = station();
  const first = createDock(s.request("m-1"));

  assert.throws(() => createDock(s.request("m-2")), DockRefused);

  removeDock(first, s.request("m-1").docksRoot);
  assert.equal(existsSync(first.path), false);
  const second = createDock(s.request("m-2"));
  assert.equal(second.branch, "mission/m-2");
});

test("docking the same mission again converges on the same Dock", () => {
  const s = station();
  const first = createDock(s.request("m-1"));
  const again = createDock(s.request("m-1"));
  assert.deepEqual(again, first);
});

test("a Docks folder reached through a link is still recognized, so re-docking and undocking work", () => {
  const s = station();
  const real = s.request("m-1").docksRoot;
  mkdirSync(real, { recursive: true });
  const link = `${real}-link`;
  symlinkSync(real, link, "junction");
  const request = { ...s.request("m-1"), docksRoot: link };

  const first = createDock(request);
  assert.deepEqual(createDock(request), first);
  removeDock(first, link);
  assert.equal(existsSync(first.path), false);
});

test("undocking twice is harmless", () => {
  const s = station();
  const dock = createDock(s.request("m-1"));
  removeDock(dock, s.request("m-1").docksRoot);
  removeDock(dock, s.request("m-1").docksRoot);
  assert.equal(existsSync(dock.path), false);
});

test("mission ids that aren't safe as a branch and folder name are refused", () => {
  const s = station();
  for (const bad of ["../escape", "Upper", "has space", "", "a".repeat(41)]) {
    assert.throws(() => createDock(s.request(bad)), DockRefused, bad);
  }
});
