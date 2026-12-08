# Pathfinder

Use when no other Profile fits the request. The Crew drafts its own Flight Plan of small verified Stages, commits a predicate test that encodes Done when before any other change, and the runner verifies every Stage until the predicate passes.

**Procedure:** [modules/procedures/pathfinder.md](../modules/procedures/pathfinder.md)

## Stages

| # | Stage | Owner | Gate | On failure |
|---|---|---|---|---|
| 1 | **Frame** | Crew | Read-only. Produces the pre-launch packet: Readback, quantified scope, Rigor Level, the predicate test and a Flight Plan of N Stages | — |
| 2 | **Pre-launch approval** | Flight Director | Built-in Hold. Approval triggers Scope Lock, and `mc approve --stages N` binds the Flight Plan: its Stage count and the packet's digest | Rejection → Recovery |
| 3 | **Predicate** | Crew → runner | Automatic (the Reproduce gate): a test-only commit on the Scope Lock base whose named test fails there while the rest of its check and every other check pass | Recycle to Predicate |
| 4 | **Stages 1 to N−1** | Crew → runner | Automatic (the Stage gate), once per Stage: a new commit on the last accepted one that changes its tree, inside the allowed files, the predicate's test files unchanged, and every check passing except the predicate itself, which may still fail. The packet must still match its digest | Recycle to the Stage; a changed packet is a Hold |
| 5 | **Stage N + Verify** | Crew → runner | Automatic (the Fix gate): only after N−1 accepted Stages, a new commit on the last one that changes its tree, the predicate still fails on the base with HEAD's test files, and a full Verify passes at HEAD. If the predicate's test files changed, the original must also pass at HEAD, or it's a Hold | Recycle to Stage N, or Hold |
| 6 | **Independent Review** | Reviewer → runner | As in bug-fix (`mc review`) | Recycle to Stage N; the second round requesting changes is a Hold |
| 7 | **Validate + Land** | Flight Director | Built-in Hold, as in bug-fix | Changes → Stage N |

**Oracle Protection:** the predicate is the repro test of bug-fix. Stage gates refuse any change to its test files, and the Fix gate proves the current version still fails on the base and, when it changed, that the original passes at HEAD.

**Plan binding:** the runner routes each `mc submit` by the bound Stage count, so the Crew can't skip a Stage, add one, or reach the Fix gate with a no-op. A plan that needs changing goes back to the Flight Director for a new approval.

**Decision Log:** the Crew keeps `.mission/decision-log.md`, one row per Stage. It is the Crew's own account, archived by Recovery, read by the Flight Director, never given to the Reviewer and never evidence.

**Any new commit** invalidates both the Verify evidence and the review verdict.

## Failure classes

As in [bug-fix](bug-fix.md#failure-classes).

## Budgets

| Limit | Value |
|---|---|
| Real failures (charged) | 3 per Stage, then Safe Mode |
| Gate attempts that weren't accepted | 9 per Stage, then Safe Mode |
| The same real failure twice in a row | Safe Mode |
| Review rounds | 2. Unresolved disagreements go to the Flight Director at Validate |
| Stall timeout | 60 minutes without a submission, checked by a T3 deadline CAPCOM schedules at Launch |
| Wall-clock and cost per Stage | Not set yet |

A Profile that runs the Stage gate counts its budgets per Stage: only attempts since the last accepted one count, so a long Flight Plan never reaches Safe Mode by succeeding, and repeated failures on one Stage still do.

The runner reads this block at Dock and pins it to the mission:

```json
{
  "retryBudget": 3,
  "gates": ["reproduce", "stage", "fix"],
  "plan": true,
  "review": "single",
  "holds": {
    "preLaunch": "always",
    "land": "always",
    "lowRisk": { "maxFiles": 3, "maxLines": 40 }
  }
}
```
