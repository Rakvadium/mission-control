# Quick fix

Use for small, low-risk changes—such as typos, copy edits, documentation tweaks or isolated one-line fixes—that do not need a separate failing reproduction commit or Independent Review when they stay inside the low-risk blast radius.

**Procedure:** [modules/procedures/quick-fix.md](../modules/procedures/quick-fix.md)

## Stages

| # | Stage | Owner | Gate | On failure |
|---|---|---|---|---|
| 1 | **Scope + approval** | Crew / Flight Director | Policy-gated Hold (`auto-if-low-risk` by default). Approval triggers Scope Lock | Rejection → Recovery |
| 2 | **Change** | Crew | — | — |
| 3 | **Verify** | Runner | Automatic (`mc verify`): HEAD changes at least one file inside the allowed files and passes a full clean-checkout Verify | Recycle to Change, or Hold |
| 4 | **Validate + Land** | Runner / Flight Director | Policy-gated Hold (`auto-if-low-risk` by default): auto-lands when within blast-radius limits and checks passed cleanly; otherwise escalates to a Human Hold | Changes → Change |

**Any new commit** invalidates the Verify evidence.

## Failure classes

As in [bug-fix](bug-fix.md#failure-classes).

## Budgets

| Limit | Value |
|---|---|
| Real failures (charged) | 2, then Safe Mode |
| Gate attempts that weren't accepted | 6 (three times the budget), then Safe Mode |
| The same real failure twice in a row | Safe Mode |
| Review rounds | 0 (no Independent Review unless overridden) |

The runner reads this block at Dock and pins it to the mission:

```json
{
  "retryBudget": 2,
  "gates": ["verify"],
  "plan": false,
  "review": "none",
  "holds": {
    "preLaunch": "auto-if-low-risk",
    "land": "auto-if-low-risk",
    "lowRisk": { "maxFiles": 3, "maxLines": 40 }
  }
}
```
