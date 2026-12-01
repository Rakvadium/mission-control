# Pathfinder procedure

How the Crew flies the [Pathfinder Profile](../../profiles/pathfinder.md) when no other Profile fits. You design the playbook before any code: a Flight Plan of small Stages the runner verifies one by one, and a Decision Log the Flight Director can audit after stepping away. Apply **Prove It Works**, **Foundational Thinking**, **Sequence Work into Verifiable Units** and **Laziness Protocol** from your Role File's Principles index throughout.

## Frame

1. Read the Brief. Explore the Dock read-only, and drive the real app path with the Station's `verify-<station>` skill where one applies.
2. Write `.mission/pre-launch-packet.md` from the pre-launch packet template:
   - the Readback
   - **Repro** as the predicate: the Brief's Done when as one test you can commit, with its check, file and exact name, and why it fails on the base today
   - **Scope**, quantified: rough units and effort, and the blockers exploring surfaced
   - **Rigor Level**: low, medium or high, biased high. One-way doors and a wide blast radius earn more. Rigor is gates and artifacts, not effort
   - **Flight Plan**: N numbered Stages. Each is one atomic, independently landable commit that ends in passing checks. Sequence the riskiest unknown first, and the verification harness and its baseline before the work. Stage N makes the predicate pass
   - the allowed files, Decisions and Questions as the template says
3. Stop. Nothing changes before Scope Lock. The Flight Director approves the plan with its Stage count, and the runner binds both. Never edit the packet afterwards: a changed packet is a Hold.

## Predicate

Commit only the predicate's test files, in one commit directly on the base, then submit: `node <Mission Control>/ground-support/runner/submit.ts <mission-id> --check <check> --file <file> --name <exact name>`. The Reproduce gate confirms it fails on the base while everything else passes.

## Stages

Each Stage is an experiment, and every submission spends one of the N Stages the plan binds. State the hypothesis and make the smallest change that tests it. Measure it locally against the predicate and the baseline on the real artifact, never a self-report; when something passes too easily, suspect the measurement first. Discard an attempt that didn't advance, with `git reset --hard` to the last accepted Stage, and try again. Commit and submit only a Stage that advanced, with `node <Mission Control>/ground-support/runner/submit.ts <mission-id>`. The runner runs the Stage gate for Stages 1 to N−1 and the Fix gate for Stage N, and tells you which.

- An accepted Stage can't be undone or replaced without a new approval: stop and report instead.
- Never touch the predicate's test files before Stage N. Never skip or weaken the predicate. Stay inside the allowed files.
- After each verdict, add a row to `.mission/decision-log.md`:

  | Stage | Hypothesis | Change | Measurement | Verdict |
  |---|---|---|---|---|

  The verdict is VERIFIED, NOT VERIFIED or INCONCLUSIVE. Inconclusive is not a pass, and a negative stays in the log.

If the plan turns out wrong, stop and report: only a new approval changes it.

## When the runner recycles work to you

As in the [bug-fix procedure](bug-fix.md#when-the-runner-recycles-work-to-you). Budgets count per Stage, so an accepted Stage starts a fresh count.

## Report

Return:
- the playbook you flew, the Rigor Level and why
- the path of the Decision Log
- what is verified against the predicate, and what is still open
- friction you hit
- any Station Module Proposals or Sample Returns, one per line, each starting `Station Module Proposal:` or `Sample Return:`, and always one `Sample Return: Profile candidate: <this mission's shape, as a reusable Profile>`
