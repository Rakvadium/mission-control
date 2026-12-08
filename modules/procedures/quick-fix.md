# Quick-fix procedure

How the Crew flies the [quick-fix Profile](../../profiles/quick-fix.md). Keep changes small, exact and inside the allowed files; if the change turns out larger or riskier than a quick fix, stop and tell the Flight Director so the mission can switch Profiles.

## Change

1. Read the Brief and inspect the target files in the Dock.
2. Make the smallest change that satisfies Done when.
3. Verify the change locally with the Station's checks before committing.
4. Stay inside the allowed files and commit on top of the Scope Lock base, then stop and report ready. The runner verifies HEAD on a clean checkout with `mc verify`.

## When the runner recycles work to you

Read the runner's reasons and earlier attempts before changing anything. On `hold` or `safe-mode`, stop and report: those go to the Flight Director.

## Report

Return:
- what changed and why
- friction you hit
- any Station Module Proposals or Sample Returns, one per line, each starting `Station Module Proposal:` or `Sample Return:`
