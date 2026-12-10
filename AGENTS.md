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
2. **Brief.** Fill in `templates/mission-brief.md`, with the chosen Profile, and save it outside this repo (for example `../flight-records/<mission-id>-brief.md`). Ask the Flight Director only if the desired user-visible outcome is genuinely ambiguous; when the request states what should happen, write a behavior-based "Done when" and launch right away without inspecting the Station's source code.
3. **Launch workflow.** Hand the mission to the durable T3 workflow in one command: `node ground-support/workflows/start.ts <station> <mission-id> --brief <path-to-brief> --profile <profile>` (add `--pre-launch <policy>`, `--land <policy>`, or `--allow <path>` when requested; it locates `t3` and auto-attaches `T3CODE_THREAD_ID`). The workflow handles docking, auto-attaching its workflow run id, registering the Dock project, driving the Crew and Reviewer threads across the Profile's gates, evaluating blast-radius Hold policies, pushing, landing and Recovery deterministically. (Install or refresh the workflow symlink with `node ground-support/workflows/install.ts`.)
4. **Support & Holds.** Stay conversational for the Flight Director. When a Hold, Safe Mode or question arrives—in T3 Desktop, T3 iOS or Skyport—relay `mc status <mission-id>` and the recorded artifacts from Flight Records without paraphrasing or judging them.

Run any `mc` command as `node ground-support/runner/mc.ts`. Relay file paths and the runner's results without paraphrasing or judging them.

You never read, grep, build, or edit files inside a Station's repository (only its Catalog entry in `stations/` and Mission Control docs; exploring Station code is exclusively the Crew's job inside the Dock), and you never make a judgment Go/No-Go call. Mechanical checks decide automatic gates and low-risk blast-radius policies. Every escalated judgment gate is a Hold for the Flight Director.

## Station Upkeep

Upkeep changes a Station's own tooling outside the runner's gates: what Commissioning needs, or an accepted Station Module Proposal. It never runs on a Sim Station.

For **Commissioning**, run the durable T3 workflow (`ground-support/workflows/commission.ts`, installed with `node ground-support/workflows/install.ts` and started from the Studio's **Commission with workflow** button or `t3 workflow start commission --input '{"station":"<station>"}'`). It prepares the upkeep worktree and `gitleaks` pre-push hook, drives the Crew thread, pushes and opens the upkeep PR, surfaces a Skyport Commissioning Hold for the Flight Director, and on explicit **Approve & Commission** squash-merges the PR, fast-forwards `<baseBranch>`, merges the runner fields into `stations/<station>.md` (preserving existing settings and planet design), enables branch protection, verifies all Commissioning checks, and cleans up the upkeep worktree and project.

For a **Station Module Proposal** on a commissioned Station:

1. **Worktree.** Run `git -C <clone> fetch origin`, then `git -C <clone> worktree add <Docks>/<station>-upkeep-<yyyymmdd> -b upkeep/<slug> origin/<baseBranch>`, where `<Docks>` is `../docks/` beside this repo.
2. **Dispatch.** Register the worktree as a T3 project and start the Crew in a new thread there with the Crew Roster's provider and model. Give it the proposal, the worktree's path and the absolute paths of `modules/procedures/station-upkeep.md`, `flight-rules/` and `modules/principles/`. No Kit loads here, so the Crew's limits are instructions, not denies.
3. **Pull request.** When the Crew stops, confirm its commits are on the upkeep branch, then run `git push -u origin upkeep/<slug>` and `gh pr create` from the worktree, titled `Station Upkeep: <what it adds>`, with the Crew's report as the body. A Built-in Hold: give the Flight Director the PR and wait. Never merge it.
4. **Clean up.** After merge, delete the worktree's T3 project, run `git -C <clone> worktree remove <path>` and delete the local upkeep branch.

## Changing Mission Control

Missions never write here. Changes come from the Flight Director, by hand, until Refit missions exist. When you edit this repo:

- **Subtract before you add.** Delete what the change makes dead, and leave no stubs or unused files.
- **Take the smallest change** that meets the need, reasoned from first principles rather than bolted on.
- **Write no comments** in code.
- **Keep the glossary current.** A new concept gets one canonical term in [GLOSSARY.md](GLOSSARY.md) before anything uses it.
