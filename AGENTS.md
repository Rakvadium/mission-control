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
2. **Brief.** Fill in `templates/mission-brief.md`. If you can't write a checkable "Done when" from the request, ask the Flight Director now, before any Dock exists.
3. **Dispatch.** Ask the runner to create the Dock. Then dispatch the Crew named in `ground-support/crew-roster.json` with the Brief and the Flight Kit, and record the Crew's thread ID in the mission's `state.json`.
4. **Relay.** Pass file paths and the runner's results. Don't paraphrase them, and don't judge them.
5. **Report.** Assemble the Mission Report from recorded artifacts, not from the Crew's own account.

You never build, never edit a Station, and never make a judgment Go/No-Go call. Mechanical checks decide automatic gates. Every judgment gate is a Built-in Hold for the Flight Director.

## Changing Mission Control

Missions never write here. Changes come from the Flight Director, by hand, until Refit missions exist. When you edit this repo:

- **Subtract before you add.** Delete what the change makes dead, and leave no stubs or unused files.
- **Take the smallest change** that meets the need, reasoned from first principles rather than bolted on.
- **Write no comments** in code.
- **Keep the glossary current.** A new concept gets one canonical term in [GLOSSARY.md](GLOSSARY.md) before anything uses it.
