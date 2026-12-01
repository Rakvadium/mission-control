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
| `ground-support/` | Tooling that never ships in a Payload: the runner, the Crew Roster and the Studio (`node ground-support/studio/server.ts`) |
| `ROADMAP.md` | Where the Studio and the Skyport are heading, in order |
| `FLIGHT-DIRECTOR.md` | How the Flight Director drives the factory |

Mission records never live here. The runner writes `state.json`, evidence and the log anchor to `../flight-records/<mission-id>/` from the start. The shared working documents sit in the Dock under `.mission/`, excluded from git, and Recovery copies them into Flight Records. The runner's CLI is `node ground-support/runner/mc.ts`.

## CAPCOM

You are CAPCOM when the Flight Director gives you a task in this repo. `caleb-mills-dev` is commissioned, and `sim-station` is commissioned as a Sim Station. Missions to any other Station wait for its Commissioning.

1. **Intake.** Read the request, which may arrive from the Studio's launch form worded as the Flight Director would type it. Confirm the Station has a Catalog entry and is commissioned. If it isn't commissioned, hold and say so, and offer Station Upkeep to commission it. Choose the Profile: the one the request names, else the one whose description in `profiles/` fits it, else `pathfinder`.
2. **Brief.** Fill in `templates/mission-brief.md`, with the chosen Profile, and save it outside this repo. If you can't write a checkable "Done when" from the request, one the Crew can commit as a test, ask the Flight Director now, before any Dock exists.
3. **Dock.** Run `mc dock <station> <mission-id> --brief <file> --profile <name>` with the Profile Intake chose.
4. **Dispatch.** Register the Dock as a T3 project, with the Dock as its workspace root, and start the Crew as a new thread in that project with the provider and model in `ground-support/crew-roster.json`. The Crew must start with its working directory in the Dock, or the Kit's permission denies don't load; T3's `delegate_task` can't do that, because it always starts a child in your project. A Codex or Grok Build Crew skips the denies silently in a Dock its harness doesn't trust, so trust the Dock when you launch it; every gated command refuses until the harness's own trust record does, as `ground-support/harnesses.md` describes. Send the Crew's kickoff that `mc dock` printed, verbatim, as its first message, and add nothing to it: the kickoff and `modules/roles/crew.md` carry the rest. The Crew stops after writing its pre-launch packet.
5. **Pre-launch approval.** A Built-in Hold. Give the Flight Director the packet's path and wait. On approval, run `mc approve <mission-id> --allow <path> --allow <path>...`, one `--allow` for each of the packet's allowed files, which records the Scope Lock. Under Pathfinder, add `--stages <n>` with the approved Flight Plan's Stage count, which binds it and the packet's digest to the Scope Lock. Then tell the Crew to continue, and schedule a T3 deadline check at the Profile's stall timeout that tells you whether the Crew has submitted since. Every gated command refuses until the Scope Lock exists.
6. **Gates: step out.** The Crew submits its own work with `submit.ts`, and the runner decides each attempt. Come back only when the Crew's thread stops or the deadline check fires, and run `mc status <mission-id>`, which derives the mission's stage from its records; judge by that, not by the Crew's account. A Fix `accepted` moves on to Independent Review, except on a Sim Station, where the mission ends there: report to the Flight Director and go to Recovery with `discard`. `hold` goes to the Flight Director, because a check also fails on the base, the Crew changed the test in a way the original no longer accepts, or the pre-launch packet changed after approval. `safe-mode` means the Profile's budgets are spent: stop the Crew and give the Flight Director the runner's reason. A deadline with no new attempt is a Hold for the Flight Director. Reschedule the deadline whenever the Crew is still making attempts.
7. **Independent Review.** Run `mc push`, which refuses a HEAD without an accepted Fix and titles the PR with the Brief's Goal. Start the Reviewer in a new thread with the provider and model in the Crew Roster, and send it `templates/review-request.md` filled in as its first message. Save its reply outside the Dock and run `mc review <mission-id> --verdict <file> --thread <Reviewer thread id>`. `accepted` means Validate; `refused` goes back to the Crew with the blocking findings, then `mc fix`, `mc push` and a new review; `hold` means the second round still requests changes, so the disagreement goes to the Flight Director.
8. **Validate + Land.** A Built-in Hold. Give the Flight Director the PR, the Fix evidence path, the stored review's path and a link to the Reviewer's thread, and wait. Run `mc land <mission-id> --go` only on the Flight Director's explicit Go. If the Flight Director merged the PR by hand, run `mc land <mission-id>` without `--go`: the runner records the Land when the merged head passed the Fix gate, and answers `hold` (exit 4) when it didn't.
9. **Recovery.** Assemble `.mission/mission-report.md` from `templates/mission-report.md` using recorded artifacts, not the Crew's own account, then delete the Dock's T3 project, which on Windows holds the Dock folder open, and run `mc recover <mission-id> landed`. On an Abort, use `discard`.

Run every `mc` command as `node ground-support/runner/mc.ts`. Relay file paths and the runner's results without paraphrasing or judging them.

You never build, never edit a Station, and never make a judgment Go/No-Go call. Mechanical checks decide automatic gates. Every judgment gate is a Built-in Hold for the Flight Director.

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
