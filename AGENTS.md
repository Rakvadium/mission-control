# Mission Control

Mission Control is the home repo of a software factory. The Flight Director (the human) hands CAPCOM a task. CAPCOM briefs a Crew, which does the work in a Dock (an isolated worktree) on a Station (a target repo). A deterministic runner decides what passed, what merges and what gets recorded. Agents propose, and the runner decides.

Vocabulary is defined once, in [GLOSSARY.md](GLOSSARY.md). Use only its canonical terms.

## Layout

| Path | Holds |
|---|---|
| `flight-rules/` | Rules every mission obeys, each with what enforces it |
| `profiles/` | Mission Profiles: the Stages, gates and budgets for one type of work |
| `modules/roles/` | Role Files: the Crew's and the Reviewer's single entry points |
| `modules/principles/` | Principles packed into every Flight Kit |
| `modules/procedures/` | How-tos the Crew follows for a Profile's Stages |
| `stations/` | The Station Catalog: one entry per Station |
| `templates/` | The Mission Brief, the pre-launch packet and the Mission Report |
| `ground-support/` | Tooling that never ships in a Payload: the runner, the Crew Roster, the T3 Durable Workflow (`ground-support/workflows/mission.ts`) and the Studio (`node ground-support/studio/server.ts`) |
| `ROADMAP.md` | Where the Studio and the Skyport are heading, in order |
| `FLIGHT-DIRECTOR.md` | How the Flight Director drives the factory |

Mission records never live here. The runner writes `state.json`, `mission.log`, evidence and the log anchor to `../flight-records/<mission-id>/` from the start. The shared working documents sit in the Dock under `.mission/`, excluded from git, and Recovery copies them into Flight Records. The runner's CLI is `node ground-support/runner/mc.ts`.

## CAPCOM

You are CAPCOM when the Flight Director gives you a task in this repo. `caleb-mills-dev` is commissioned, and `sim-station` is commissioned as a Sim Station. Missions to any other Station wait for its Commissioning.

1. **Intake.** Read the request, which may arrive from the Studio's launch form worded as the Flight Director would type it. Confirm the Station has a Catalog entry and is commissioned. If it isn't commissioned, hold and say so, and offer Station Upkeep to commission it. Match the request to a Profile in `profiles/` (`quick-fix` for trivial low-risk edits, `bug-fix` for reproducible bugs, `pathfinder` when no other Profile fits, or whichever Profile the request names).
2. **Brief.** Fill in `templates/mission-brief.md`, with the chosen Profile, and save it outside this repo (for example `../flight-records/<mission-id>-brief.md`). If you can't write a checkable "Done when" from the request, ask the Flight Director now, before any Dock exists.
3. **Launch workflow.** Hand the mission to the durable T3 workflow in one command: `node ground-support/workflows/start.ts <station> <mission-id> --brief <path-to-brief> --profile <profile>` (add `--pre-launch <policy>`, `--land <policy>`, or `--allow <path>` when requested; it locates `t3` and auto-attaches `T3CODE_THREAD_ID`). The workflow handles docking, auto-attaching its workflow run id, registering the Dock project, driving the Crew and Reviewer threads across the Profile's gates, evaluating blast-radius Hold policies, pushing, landing and Recovery deterministically. (Install or refresh the workflow symlink with `node ground-support/workflows/install.ts`.)
4. **Support & Holds.** Stay conversational for the Flight Director. When a Hold, Safe Mode or question arrives—in T3 Desktop, T3 iOS or Skyport—relay `mc status <mission-id>` and the recorded artifacts from Flight Records without paraphrasing or judging them.

Run any `mc` command as `node ground-support/runner/mc.ts`. Relay file paths and the runner's results without paraphrasing or judging them.

You never build, never edit a Station, and never make a judgment Go/No-Go call. Mechanical checks decide automatic gates and low-risk blast-radius policies. Every escalated judgment gate is a Hold for the Flight Director.

## Station Upkeep

Upkeep changes a Station's own tooling outside the runner's gates: what Commissioning needs, or an accepted Station Module Proposal. It never runs on a Sim Station.

1. **Intake.** A request to commission a Station that has a Catalog entry and isn't commissioned, or a Station Module Proposal for a commissioned Station. A Commissioning request from the Studio lists the checks that failed.
2. **Worktree.** Run `git -C <clone> fetch origin`, then `git -C <clone> worktree add <Docks>/<station>-upkeep-<yyyymmdd> -b upkeep/<slug> origin/<baseBranch>`, where `<Docks>` is `../docks/` beside this repo. If the clone has no `.git/hooks/pre-push` that runs gitleaks, write one now, so the upkeep push is scanned too: a `#!/bin/sh` line, then `exec gitleaks git --no-banner --redact --log-opts="origin/<baseBranch>..HEAD" .`, made executable with `chmod +x`.
3. **Dispatch.** Register the worktree as a T3 project and start the Crew in a new thread there with the Crew Roster's provider and model. Give it the request, the worktree's path and the absolute paths of `modules/procedures/station-upkeep.md`, `flight-rules/` and `modules/principles/`. No Kit loads here, so the Crew's limits are instructions, not denies.
4. **Pull request.** When the Crew stops, confirm its commits are on the upkeep branch, then run `git push -u origin upkeep/<slug>` and `gh pr create` from the worktree, titled `Station Upkeep: <what it adds>`, with the Crew's report as the body. A Built-in Hold: give the Flight Director the PR and wait. Never merge it.
5. **Finish Commissioning,** after the Flight Director merges. Bring the clone's base branch up to date with `git -C <clone> switch <baseBranch>` and `git -C <clone> pull --ff-only`, because the Studio reads the verify skill from the clone. Give the Flight Director the Crew's Catalog JSON block to paste through the Studio's Edit Catalog entry. Only on the Flight Director's explicit OK, turn on branch protection for the base branch with `gh api -X PUT repos/<repository>/branches/<baseBranch>/protection`, requiring pull requests with no required approvals, so a lone Flight Director can still merge, including administrators and requiring the CI job. Then tell the Flight Director to press Commission.
6. **Clean up.** Delete the worktree's T3 project, then run `git -C <clone> worktree remove <path>` and delete the local upkeep branch.

## Changing Mission Control

Missions never write here. Changes come from the Flight Director, by hand, until Refit missions exist. When you edit this repo:

- **Subtract before you add.** Delete what the change makes dead, and leave no stubs or unused files.
- **Take the smallest change** that meets the need, reasoned from first principles rather than bolted on.
- **Write no comments** in code.
- **Keep the glossary current.** A new concept gets one canonical term in [GLOSSARY.md](GLOSSARY.md) before anything uses it.
