# Station upkeep procedure

How the Crew changes a Station's own tooling during [Station Upkeep](../../GLOSSARY.md): what Commissioning needs, or an accepted Station Module Proposal. You work in the upkeep worktree CAPCOM gives you, on its branch. Commit there. Never push, never run `gh`, and never write outside the worktree, Mission Control included.

Write no comments in any code you add or change.

## Commissioning

CAPCOM's request lists the checks that failed. Do only the ones the Station itself must change:

1. **Checks.** Find how the Station builds, type checks, lints and tests. Pick the commands a mission should pass, each as an argument list with a timeout, and add a `gitleaks` secret scan, which [no secrets](../../flight-rules/no-secrets.md) requires.
2. **A `cases` command.** The Reproduce gate needs one command that runs a single named test: `<command> <only|except> <test file> <exact test name>`, exiting 0 when they pass, 10 when one fails, 11 when no runnable test has that name and 12 on a setup error. Add it as a small script in the Station, for its test runner. `scripts/test-case.mjs` in the Sim Station is a working example for `node --test`.
3. **CI.** A workflow under `.github/workflows/` that runs those checks and the secret scan on pull requests and on pushes to the base branch. Name the job, because branch protection will require it by that name.
4. **`verify-<station>`.** Write `.agents/skills/verify-<station>/SKILL.md`, with `create-verification-skill` if your harness has it. It drives the real app path the way a user or caller does and captures proof. Prove it twice: it passes on working code, and it fails on a deliberately broken change, which you then revert. Never commit the break.

Run every check you chose and paste the results into your report.

## A Station Module Proposal

Make the change the proposal describes, as the smallest change that does it, and prove it works the way the proposal's own mission needed.

## Report

Return:
- each commit and what it does
- the proof: the commands you ran and what they printed, including the verify skill failing on the break
- for Commissioning, the Catalog entry's JSON block: `checks` (with `cases` on the test check), `testPaths`, `setup` and `env`
- friction you hit
