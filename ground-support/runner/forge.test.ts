import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { ghForge } from "./forge.ts";
import { fakeGh } from "./test-station.ts";

const HEAD = "a".repeat(40);

test("merge marks the draft PR ready, squash-merges with the head commit pinned and returns the merged SHA", async () => {
  const gh = fakeGh(`if(a[1]==="view")process.stdout.write("${"e".repeat(40)}\\n");`);

  const merged = await ghForge("owner/site", tmpdir(), gh.env).merge(42, HEAD);

  assert.equal(merged, "e".repeat(40));
  assert.deepEqual(gh.calls()[0], ["pr", "ready", "42", "--repo", "owner/site"]);
  const merge = gh.calls()[1] ?? [];
  assert.deepEqual(merge.slice(0, 3), ["pr", "merge", "42"]);
  assert.ok(merge.includes("--squash"));
  assert.equal(merge[merge.indexOf("--match-head-commit") + 1], HEAD);
});

test("opening a draft PR returns the number from the URL GitHub prints", async () => {
  const gh = fakeGh(`process.stdout.write("https://github.com/owner/site/pull/17\\n");`);

  const number = await ghForge("owner/site", tmpdir(), gh.env).openPullRequest("mission/m-1", "main", "Fix it", "body");

  assert.equal(number, 17);
  const create = gh.calls()[0] ?? [];
  assert.ok(create.includes("--draft"));
  assert.equal(create[create.indexOf("--head") + 1], "mission/m-1");
});

test("a refused merge throws with GitHub's reason", async () => {
  const gh = fakeGh(`process.stderr.write("head commit changed");process.exit(1);`);
  await assert.rejects(ghForge("owner/site", tmpdir(), gh.env).merge(42, HEAD), /head commit changed/);
});

test("closing a PR and deleting its branch call the matching GitHub endpoints", async () => {
  const gh = fakeGh();
  const forge = ghForge("owner/site", tmpdir(), gh.env);

  await forge.closePullRequest(42);
  await forge.deleteRemoteBranch("mission/m-1");

  assert.deepEqual(gh.calls(), [
    ["pr", "close", "42", "--repo", "owner/site"],
    ["api", "-X", "DELETE", "repos/owner/site/git/refs/heads/mission/m-1"],
  ]);
});

test("deleting a branch that was never pushed is not an error, but other failures are", async () => {
  const missing = fakeGh(`process.stderr.write("gh: Not Found (HTTP 404)");process.exit(1);`);
  await ghForge("owner/site", tmpdir(), missing.env).deleteRemoteBranch("mission/m-1");

  const broken = fakeGh(`process.stderr.write("gh: Server Error (HTTP 500)");process.exit(1);`);
  await assert.rejects(ghForge("owner/site", tmpdir(), broken.env).deleteRemoteBranch("mission/m-1"), /500/);
});
