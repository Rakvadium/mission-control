import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDock, DockRefused, type DockRequest, removeDock } from "./dock.ts";
import { commit, sh as git, makeStation } from "./test-station.ts";

function station(): { request: (missionId: string) => DockRequest; origin: string; stationPath: string } {
  const { root, origin, stationPath } = makeStation();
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

test("docking the same mission again converges on the same Dock, even through a linked Docks folder", () => {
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

test("mission ids that aren't safe as a branch and folder name are refused before anything is touched", () => {
  const docksRoot = join(mkdtempSync(join(tmpdir(), "dock-ids-")), "docks");
  for (const bad of ["../escape", "Upper", "has space", "", "a".repeat(41)]) {
    const request = { missionId: bad, station: "site", stationPath: join(docksRoot, "no-station"), baseBranch: "main", docksRoot };
    assert.throws(() => createDock(request), DockRefused, bad);
  }
  assert.equal(existsSync(docksRoot), false);
});

test("one mission undocking can't release another mission's Station Lock", () => {
  const s = station();
  const first = createDock(s.request("m-1"));
  const impostor = { ...first, missionId: "m-2", path: join(first.path, "..", "site-m-2"), branch: "mission/m-2" };

  removeDock(impostor, s.request("m-1").docksRoot);

  assert.throws(() => createDock(s.request("m-2")), /locked by mission m-1/);
  assert.equal(existsSync(first.path), true);
});

test("an existing worktree on the wrong branch is refused instead of reused", () => {
  const s = station();
  const first = createDock(s.request("m-1"));
  git(first.path, "checkout", "-q", "-b", "elsewhere");

  assert.throws(() => createDock(s.request("m-1")), /is a worktree on refs\/heads\/elsewhere, not mission\/m-1/);
});
