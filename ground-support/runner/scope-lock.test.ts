import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { approveScope, currentScopeLock, requireScopeLock, ScopeLockRefused } from "./scope-lock.ts";

const approval = { briefDigest: "sha256:brief", baseSha: "b".repeat(40), allowedFiles: ["app/page.tsx", "app/**"] };

function records(): string {
  return mkdtempSync(join(tmpdir(), "scope-lock-"));
}

test("a mission has no Scope Lock until the first approval, which is lock 1 stamped by the runner's clock", () => {
  const dir = records();
  assert.equal(currentScopeLock(dir), undefined);
  assert.throws(() => requireScopeLock(dir, "m-1"), /no Scope Lock/);

  const before = Date.now();
  const lock = approveScope(dir, approval);

  assert.equal(lock.id, 1);
  assert.deepEqual(currentScopeLock(dir), lock);
  assert.ok(Date.parse(lock.approvedAt) >= before - 1000);
});

test("re-approval adds a new lock instead of rewriting the old one, and the newest is current", () => {
  const dir = records();
  const first = approveScope(dir, approval);
  const second = approveScope(dir, { ...approval, briefDigest: "sha256:amended", allowedFiles: ["app/other.tsx"] });

  assert.equal(second.id, 2);
  assert.deepEqual(currentScopeLock(dir), second);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "scope-locks", "0001.json"), "utf8")), first);
});

test("allowed files must be a non-empty list of relative paths inside the Station", () => {
  const dir = records();
  for (const allowedFiles of [[], [""], ["/etc/passwd"], ["C:\\x"], ["../outside"], ["app/../../x"]]) {
    assert.throws(() => approveScope(dir, { ...approval, allowedFiles }), ScopeLockRefused, JSON.stringify(allowedFiles));
  }
  assert.equal(currentScopeLock(dir), undefined);
});
