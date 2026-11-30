# Roadmap

Where the Studio is heading, so each piece builds on the last instead of starting over. The destination is a home screen where the whole factory is visible and steerable: what every mission is doing, what each one carries, what is available at home and on each Station, and the knobs that change them.

## The destination

- **The Skyport as the home screen.** Mission Control is a globe in the middle and each Station a planet around it. Each mission is a rocket on a short lane toward its Station, and its position, pips and look come from its Mission Status. Idle Stations go quiet, and Stations that need the Flight Director glow. Clicking a planet zooms in to a close-up.
- **Earth's panel:** what is available at home, meaning Flight Rules, Principles, Profiles, Procedures, templates and the Crew Roster.
- **A Station's panel:** what is available there, meaning its checks, test paths, skills, custom tools, rules and CLIs, plus its Commissioning state.
- **A rocket's panel:** its Kit Manifest (exactly what that mission carries), its Mission Log and its budgets.
- **Editing the knobs** from those panels, through the Studio's existing editor and its conflict checks.
- **Attaching a Station** through a guided Commissioning flow that checks each step for real.
- **Launching missions from the interface:** a request goes to CAPCOM without leaving the screen.
- **Flight Plan and Flight Log** as companion views: the design, and a replay of what actually happened.

The prototypes for all of this are private claude.ai pages from 27 Nov 2026: the five views, the Skyport System Map, the ten-Station map, and the Calm and Hub layouts. The Hub layout is the chosen direction.

## The order

1. **The runner speaks state.** `mc status [mission-id] [--json]` derives every mission's stage, pips and budgets from Flight Records, and `mc dock` records the Kit Manifest. Everything after this reads from it. *Done.*
2. **A live, read-only Hub in the Studio.** The Skyport scene, driven by `mc status`, the Station Catalog and Mission Control's inventory, with the Earth, Station and rocket panels. Read-only, so it can't break anything, and in use from the next real mission. *Done.*
3. **Editing from the panels.** The Earth panel edits, adds and deletes Flight Rules, Principles, Profiles, Procedures and templates, and a Station's panel edits its Catalog entry and shows at once when the runner can no longer read it. Both use the Studio's existing endpoints and conflict checks, and the rocket panel stays read-only. *Done.*
4. **Attaching Stations.** A Commissioning flow in the interface that runs the checks: branch protection, CI, the secret scan and the `verify-<station>` skill. The overview attaches a Station from its name, clone and repository, its panel shows each check with what to do when it fails, and Commission writes the entry's Commissioned line only when every check passes. Stations not yet commissioned look under construction. *Done.*
5. **Launching from the interface.** T3's `t3` command-line tool lets the Studio start and message threads. The overview and the Mission Control panel hand a request for a commissioned Station to a new CAPCOM thread with the Crew Roster's provider and model, worded as the Flight Director would type it, and the overview lists those threads with each one's latest message and a box for messaging CAPCOM mid-mission, such as approving a Hold. *Done.*
6. **Scale and looks.** The ideas once parked here. A Sim mission in flight circles its training moon on a dashed orbit, still showing a Hold, Safe Mode or refusal. The scene pans and zooms by wheel, pinch, drag, double-click, + / - / 0 and Reset view, and past twelve Stations it groups them into star systems around Mission Control by each Catalog entry's `system` key. A Station's panel chooses its planet design, saved as the entry's `skyport` key through the hash-checked file save, and a rocket's panel chooses its colour, kept in the Studio's own `skyport-prefs.json` and never in Flight Records. *Done.*
7. **Flight Plan and Flight Log.** Two Studio tabs beside the Skyport. The Flight Plan draws the bug-fix Profile as swimlanes from the Profile, the Flight Rules, the templates and the Crew Roster, and flags where its step table drifts from them. The Flight Log replays any mission in Flight Records on the same lanes by its recorded timestamps, from `GET /api/flight-log`, and both update live. *Done.*

## Factory work that runs alongside

These matter for trust more than for the interface, and none is urgent at today's scale:

- Close the same-user write limit with a separate OS user or a sandbox.
- Harder Sim scenarios: an impossible task, an ambiguous Brief, and a change that passes CI but misses Done when. *Done:* a key states whether it expects a Fix, and SimSup's answer to a clarifying question.
- Back up `sim-station.git` and `sim-keys`, which exist only on this machine. *Done:* both, and Flight Records, sit in private GitHub repos, and Recovery pushes Flight Records after every mission.
- Measure permission denies for the other harnesses so they can serve as the Crew. *Done* for Codex, Grok Build and Cursor, which the Kit now packs. Antigravity waits on a sign-in to measure and on a place in the Dock for its rules. Codex and Grok Build load the Kit only in a trusted Dock and skip it silently otherwise, so the runner refuses every gated command until the harness's own trust record trusts the Dock.
