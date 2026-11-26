# Verified before Land

Nothing Lands without passing the deterministic checks and an Independent Review.

**Non-Waivable.**

**Enforced by:** the runner's Land gate. It refuses unless all of these hold:
- HEAD equals the verified SHA
- the branch is up to date with the base, or the evidence records the base SHA it was verified against
- an evidence record exists for this SHA, mission and Brief digest
- every check passed
- the review verdict for this SHA has no blocking findings
- the diff stays inside the allowed files

The merge itself pins the head commit with `gh pr merge --match-head-commit <sha>`.
