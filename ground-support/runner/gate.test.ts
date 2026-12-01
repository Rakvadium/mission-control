import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gateAttempts, recordAttempt, safeModeReason } from "./gate.ts";

function records(attempts: { charged: boolean; reasons?: string[]; verdict?: string }[]): string {
  const dir = mkdtempSync(join(tmpdir(), "gate-records-"));
  mkdirSync(join(dir, "gates"));
  attempts.forEach((attempt, index) => {
    const full = { gate: "fix", verdict: attempt.charged ? "refused" : "infrastructure", reasons: [`reason ${index}`], ...attempt };
    writeFileSync(join(dir, "gates", `${String(index).padStart(4, "0")}.json`), JSON.stringify(full));
  });
  return dir;
}

test("Safe Mode starts when charged failures reach the budget, and not before", () => {
  assert.equal(safeModeReason(records([{ charged: true }, { charged: false }, { charged: true }]), 3), undefined);
  assert.match(safeModeReason(records([{ charged: true }, { charged: true }, { charged: true }]), 3) ?? "", /3 real failures of 3/);
});

test("Safe Mode starts at three times the budget in attempts of any kind, not counting Safe Mode refusals", () => {
  const uncharged = Array.from({ length: 8 }, () => ({ charged: false }));
  assert.equal(safeModeReason(records([...uncharged, { charged: false, verdict: "safe-mode" }]), 3), undefined);
  assert.match(safeModeReason(records([...uncharged, { charged: false }]), 3) ?? "", /9 gate attempts, the ceiling of 9/);
});

test("Safe Mode counts only attempts that weren't accepted toward the ceiling, so many accepted Stages never trip it", () => {
  const accepted = Array.from({ length: 20 }, () => ({ charged: false, verdict: "accepted" }));
  const failed = Array.from({ length: 8 }, () => ({ charged: false }));
  assert.equal(safeModeReason(records([...accepted, ...failed]), 3), undefined);
  assert.match(safeModeReason(records([...accepted, ...failed, { charged: false, verdict: "hold" }]), 3) ?? "", /failed 9 gate attempts, the ceiling of 9/);
});

test("Safe Mode starts when the same real failure happens twice in a row", () => {
  const same = { charged: true, reasons: ["lint must pass"] };
  assert.match(safeModeReason(records([same, same]), 5) ?? "", /same real failure happened twice in a row/);
  assert.equal(safeModeReason(records([same, { charged: false, reasons: ["lint must pass"] }, same]), 5), undefined);
  assert.equal(safeModeReason(records([same, { charged: true, reasons: ["other"] }]), 5), undefined);
});

test("attempts read back in the order they were written, even within one millisecond", () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-order-"));
  const heads = Array.from({ length: 40 }, (_, i) => String(i).padStart(40, "0"));
  for (const head of heads) recordAttempt(dir, { gate: "fix", missionId: "m-1", scopeLockId: 1, head, verdict: "refused", reasons: [], steps: [], charged: true, flakes: [] });
  assert.deepEqual(gateAttempts(dir).map((a) => a.head), heads);
});
