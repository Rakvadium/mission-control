# Verified before Land

Nothing Lands without passing the deterministic checks and an Independent Review.

**Non-Waivable.**

**Enforced by:** the runner's Land gate. It refuses unless all of these hold:
- HEAD passed the Fix gate under the current Scope Lock, and that Fix's evidence record passed for this SHA, mission and Brief digest
- the branch forks from the current base
- the latest stored review for HEAD approves, with no blocking findings
- the diff stays inside the allowed files

The merge itself pins the head commit with `gh pr merge --match-head-commit <sha>`.
