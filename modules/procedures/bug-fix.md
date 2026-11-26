# Bug-fix procedure

How the Crew flies the [bug-fix Profile](../../profiles/bug-fix.md). Every shipped line traces to evidence. A change that "might help" is a hypothesis, not a fix, and it doesn't ship.

Write no comments in any code you add or change, including doc comments in tests and stories, even where the surrounding file has them.

## Explore + plan

1. Read the Brief. Explore the Dock read-only.
2. Reproduce the bug by driving the real app path, using the Station's `verify-<station>` skill, until you've seen it happen yourself.
3. Write the pre-launch packet from `templates/pre-launch-packet.md`:
   - the Readback, in your own words
   - the Flight Plan
   - the repro test as its check, file and exact name
   - the files you expect to change
   - the judgment calls you made, with reasons
   - blocking questions only, meaning the work can't proceed without the answer. Decide everything else yourself.
4. Stop. Nothing changes before Scope Lock.

## Reproduce

Write the smallest test that fails on the base SHA for the reason the Brief describes. Commit only test files, in one commit directly on the base. Report the test as its check, file and exact name. The runner's Reproduce gate confirms it runs and fails on the base code while everything else passes.

## Fix

1. Narrow down the cause. List the candidate hypotheses and rule them out with runtime evidence, splitting the remaining problem space as much as each step allows. When the program's state is unclear, instrument it and read it, rather than guessing.
2. Fix the first place the system went wrong, not the place the symptom showed up.
3. Make the smallest change the evidence justifies. When evidence refutes a hypothesis, revert what that hypothesis motivated.
4. Stay inside the allowed files. Never edit, skip or weaken the repro test to make it pass. Build the fix on top of the Reproduce commit. The runner's Fix gate re-runs your test against the original code and refuses a test that no longer catches the bug.

## When the runner recycles work to you

Read the failure output and the earlier attempts before changing anything. If two fixes that rest on the same premise have failed, write that premise down and test it before writing another fix.

## Report

Return:
- what was broken
- the root cause
- the fix
- the repro test's output, failing then passing, pasted verbatim
- friction you hit
- any Station Module proposals or Sample Returns
