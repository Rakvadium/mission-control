# Bug fix

Use for behavior that is wrong and can be reproduced. The Crew proves the bug with a failing test before changing any code.

**Procedure:** [modules/procedures/bug-fix.md](../modules/procedures/bug-fix.md)

## Stages

| # | Stage | Owner | Gate | On failure |
|---|---|---|---|---|
| 1 | **Explore + plan** | Crew | Read-only. Produces the pre-launch packet | — |
| 2 | **Pre-launch approval** | Flight Director | Built-in Hold. Approval triggers Scope Lock | Rejection → Recovery |
| 3 | **Reproduce** | Crew → runner | Automatic (`mc reproduce`): the first Reproduce is a test-only commit whose parent is the Scope Lock base, and the named test runs and fails on the base code while the rest of its check and every other check pass. Whether it fails for the stated reason is judged by the Independent Review and the Flight Director | Recycle to Reproduce |
| 4 | **Fix** | Crew | — | — |
| 5 | **Verify** | Runner | Automatic (`mc fix`): HEAD descends from the accepted Reproduce, the test still runs and fails on the base code with HEAD's test files, and a full Verify passes at HEAD. If the test files changed since Reproduce, the original test must also pass on the fixed code, or it's a Hold | Recycle to Fix, or Hold |
| 6 | **Independent Review** | Reviewer → runner | Automatic (`mc review`): a verdict for HEAD, from a Reviewer the Crew Roster gives a different provider, approves with no blocking findings | Recycle to Fix; the second round requesting changes is a Hold |
| 7 | **Validate + Land** | Flight Director | Built-in Hold: Land now, Land later, or request changes | Changes → Fix |

**Oracle Protection:** the repro test still exists, isn't skipped, and wasn't weakened. The Fix gate proves it twice: the current test must still catch the bug on the base code, and when the test changed, the original must still pass on the fix.

**Any new commit** invalidates both the Verify evidence and the review verdict.

## Failure classes

The runner classifies each failure before anything counts against a budget.

1. **Flake:** the check passes when rerun on the same code. Logged as an Advisory, and no retry is used.
2. **Base failure:** the check also fails on the base SHA. The mission goes into a Hold for the Flight Director, and no retry is used.
3. **Real failure:** it fails on the Crew's code but passes on the base. It counts against the budget and recycles.
4. **Infrastructure:** a setup error, timeout, network error, rate limit or harness crash. Not charged. CAPCOM reruns the gate with no code changes, and an infrastructure failure that persists reaches the attempt ceiling, then Safe Mode.

## Budgets

| Limit | Value |
|---|---|
| Real failures (charged) | 3, then Safe Mode |
| Gate attempts that weren't accepted | 9 (three times the budget), then Safe Mode |
| The same real failure twice in a row | Safe Mode |
| Review rounds | 2. Unresolved disagreements go to the Flight Director at Validate |
| Stall timeout | 60 minutes without a submission, checked by a T3 deadline CAPCOM schedules at Launch |
| Wall-clock and cost per Stage | Not set yet |

Only real failures are charged: a named test that ran with the wrong result, or a check that failed by exit code on the mission's code but passed on the base. A failure that passes when rerun once is a flake, logged and not charged. A check that also fails on the base is a base failure: a Hold for the Flight Director, not charged. Setup errors, timeouts and refusals before anything runs aren't charged either. These values are starting points to tune as real missions come in.

The runner reads this block at Dock and pins it to the mission, so a later edit here changes only missions docked after it. `gates` selects, in order, the gate kinds the runner runs, while `plan`, `review` and `holds` configure the rest of the Playbook:

```json
{
  "retryBudget": 3,
  "gates": ["reproduce", "fix"],
  "plan": true,
  "review": "single",
  "holds": {
    "preLaunch": "always",
    "land": "always",
    "lowRisk": { "maxFiles": 3, "maxLines": 40 }
  }
}
```
