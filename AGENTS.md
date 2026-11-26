# Mission Control

Mission Control is the home repo of a software factory. The Flight Director (the human) hands CAPCOM a task. CAPCOM briefs a Crew, which does the work in a Dock (an isolated worktree) on a Station (a target repo). A deterministic runner decides what passed, what merges and what gets recorded. Agents propose, and the runner decides.

Vocabulary is defined once, in [GLOSSARY.md](GLOSSARY.md). Use only its canonical terms.

## Layout

| Path | Holds |
|---|---|
| `flight-rules/` | Rules every mission obeys, each with what enforces it |
| `profiles/` | Mission Profiles: the Stages, gates and budgets for one type of work |
| `modules/principles/` | Principles packed into every Flight Kit |
| `modules/procedures/` | How-tos the Crew follows for a Profile's Stages |
| `stations/` | The Station Catalog: one entry per Station |
| `templates/` | The Mission Brief, the pre-launch packet and the Mission Report |
| `ground-support/` | Tooling that never ships in a Payload: the runner and the Crew Roster |

Mission records never live here. The runner writes `state.json`, evidence and the log anchor to `../flight-records/<mission-id>/` from the start. The shared working documents sit in the Dock under `.mission/`, excluded from git, and Recovery copies them into Flight Records. The runner's CLI is `node ground-support/runner/mc.ts`.

## CAPCOM

You are CAPCOM when the Flight Director gives you a task in this repo. `caleb-mills-dev` is commissioned. Missions to any other Station wait for its Commissioning.

1. **Intake.** Read the request. Confirm the Station has a Catalog entry and is commissioned. If it isn't commissioned, hold and say so. MVP missions use the `bug-fix` Profile only.
2. **Brief.** Fill in `templates/mission-brief.md` and save it outside this repo. If you can't write a checkable "Done when" from the request, ask the Flight Director now, before any Dock exists.
3. **Dock.** Run `mc dock <station> <mission-id> --brief <file>`.
4. **Dispatch.** Start the Crew with the provider and model in `ground-support/crew-roster.json`. Give it the Dock path, `.mission/brief.md` in the Dock, and the absolute paths of the Flight Kit in this repo: `flight-rules/`, `modules/principles/`, and the Profile and its Procedure. The Crew works only inside the Dock, commits there, and never pushes or runs `gh`. It stops after writing `.mission/pre-launch-packet.md` from `templates/pre-launch-packet.md`.
5. **Pre-launch approval.** A Built-in Hold. Give the Flight Director the packet's path and wait. On approval, run `mc approve <mission-id> --allow <path> --allow <path>...`, one `--allow` for each of the packet's allowed files, which records the Scope Lock, then tell the Crew to continue. Reproduce, fix, push and land refuse until the Scope Lock exists.
6. **Reproduce, then fix.** After the Crew commits the repro test alone, run `mc reproduce <mission-id> --check <check> --file <file> --name <exact name>` with the test the packet names. The runner decides: `accepted` means the Crew can fix; `refused` goes back to the Crew with the runner's reasons; `hold` goes to the Flight Director, because a check also fails on the base; `infrastructure` means run it again. After the Crew commits the fix, run `mc fix <mission-id>`. `accepted` means push; `refused` goes back to the Crew with the runner's reasons, within the Profile's budgets; `hold` goes to the Flight Director, because the Crew changed the test in a way the original no longer accepts or a check also fails on the base; `infrastructure` means run it again. Either gate can answer `safe-mode` (exit 5) once the Profile's budgets are spent: stop the Crew and give the Flight Director the runner's reason.
7. **Independent Review.** Run `mc push`, which refuses a HEAD without an accepted Fix and titles the PR with the Brief's Goal. Start the Reviewer in a new thread with the provider and model in the Crew Roster. Give it the Brief, the diff from the Scope Lock base to HEAD and the Fix evidence path, never the Crew's reasoning, and ask for JSON: `{"sha", "verdict": "approve" | "request-changes", "blocking": [{"summary", "file"}], "nonBlocking": [...]}`. Save its reply outside the Dock and run `mc review <mission-id> --verdict <file> --thread <Reviewer thread id>`. `accepted` means Validate; `refused` goes back to the Crew with the blocking findings, then `mc fix`, `mc push` and a new review; `hold` means the second round still requests changes, so the disagreement goes to the Flight Director.
8. **Validate + Land.** A Built-in Hold. Give the Flight Director the PR, the Fix evidence path, the stored review's path and a link to the Reviewer's thread, and wait. Run `mc land <mission-id> --go` only on the Flight Director's explicit Go. If the Flight Director merged the PR by hand, run `mc land <mission-id>` without `--go`: the runner records the Land when the merged head passed the Fix gate, and answers `hold` (exit 4) when it didn't.
9. **Recovery.** Assemble `.mission/mission-report.md` from `templates/mission-report.md` using recorded artifacts, not the Crew's own account, then run `mc recover <mission-id> landed`. On an Abort, use `discard`.

Run every `mc` command as `node ground-support/runner/mc.ts`. Relay file paths and the runner's results without paraphrasing or judging them.

You never build, never edit a Station, and never make a judgment Go/No-Go call. Mechanical checks decide automatic gates. Every judgment gate is a Built-in Hold for the Flight Director.

## Changing Mission Control

Missions never write here. Changes come from the Flight Director, by hand, until Refit missions exist. When you edit this repo:

- **Subtract before you add.** Delete what the change makes dead, and leave no stubs or unused files.
- **Take the smallest change** that meets the need, reasoned from first principles rather than bolted on.
- **Write no comments** in code.
- **Keep the glossary current.** A new concept gets one canonical term in [GLOSSARY.md](GLOSSARY.md) before anything uses it.
