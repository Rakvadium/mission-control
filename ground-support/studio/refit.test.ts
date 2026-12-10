import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { sh } from "../runner/test-station.ts";
import { clearRefitSession, formatRefitPr, readRefitSession, refitDiff, refitSlug, undoRefit, writeRefitSession } from "./refit.ts";

describe("studio refit", () => {
  it("builds whole-word refit slugs and persists/clears active session JSON", () => {
    assert.equal(refitSlug("Tighten card header spacing on Skyport"), "tighten-card-header");
    assert.equal(refitSlug("Anything", "Custom Slug!"), "custom-slug");
    assert.match(refitSlug(""), /^workshop-[a-z0-9]+$/);

    const records = mkdtempSync(join(tmpdir(), "mc-refit-rec-"));
    assert.equal(readRefitSession(records), null);
    const saved = writeRefitSession(records, {
      id: "header-polish",
      goal: "Tighten card header",
      branch: "refit/header-polish",
      baseSha: "a".repeat(40),
      worktreePath: join(records, "wt"),
      previewPort: 4479,
      previewUrl: "http://localhost:4479",
      status: "ready",
      detail: "Ready",
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      turns: 1,
    });
    assert.equal(saved.id, "header-polish");
    assert.equal(readRefitSession(records)?.branch, "refit/header-polish");
    clearRefitSession(records);
    assert.equal(readRefitSession(records), null);
  });

  it("computes live refitDiff and undoes uncommitted edits cleanly", () => {
    const root = mkdtempSync(join(tmpdir(), "mc-refit-wt-"));
    const records = mkdtempSync(join(tmpdir(), "mc-refit-rec-"));
    sh(root, "init", "-q");
    sh(root, "config", "user.email", "test@example.com");
    sh(root, "config", "user.name", "Test");
    writeFileSync(join(root, "app.js"), "console.log(1);\n");
    sh(root, "add", ".");
    sh(root, "commit", "-qm", "init");
    const baseSha = sh(root, "rev-parse", "HEAD");

    writeFileSync(join(root, "app.js"), "console.log(2);\n");
    writeFileSync(join(root, "extra.js"), "console.log(3);\n");

    writeRefitSession(records, {
      id: "quick-tweak",
      goal: "Tweak app",
      branch: "refit/quick-tweak",
      baseSha,
      worktreePath: root,
      previewPort: 4479,
      previewUrl: "http://localhost:4479",
      status: "ready",
      detail: "Ready",
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      turns: 1,
    });

    const diff = refitDiff(records);
    assert.ok(diff);
    assert.equal(diff.files.length, 1);
    assert.equal(diff.files[0]?.path, "app.js");
    assert.equal(diff.files[0]?.additions, 1);
    assert.equal(diff.dirty.length, 2);

    const undone = undoRefit({ root, docksRoot: root, flightRecordsRoot: records, env: {} });
    assert.equal(undone.status, "ready");
    assert.equal(existsSync(join(root, "extra.js")), false);
    assert.deepEqual(refitDiff(records)?.dirty, []);
  });

  it("formats Refit PR title overrides and multi-tweak changelogs", () => {
    const base = {
      id: "workshop-abc12",
      goal: "Live Refit Workshop",
      branch: "refit/workshop-abc12",
      baseSha: "a".repeat(40),
      worktreePath: "/tmp/wt",
      previewPort: 4479,
      previewUrl: "http://localhost:4479",
      status: "ready" as const,
      detail: "Ready",
      startedAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:00:00.000Z",
      turns: 2,
      tweaks: ["Tighten top nav spacing", "Make Mission cards wider on desktop"],
    };
    const pr = formatRefitPr(base, "Skyport UI polish pass");
    assert.equal(pr.title, "Refit: Skyport UI polish pass");
    assert.match(pr.body, /### Tweaks\n- Tighten top nav spacing\n- Make Mission cards wider on desktop/);
    assert.equal(formatRefitPr(base, "Refit: Already prefixed").title, "Refit: Already prefixed");
  });
});
