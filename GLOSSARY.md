# Mission Control Glossary

Version 0.2, 2026-11-25. The single source of truth for Mission Control vocabulary. It supersedes the brainstorm glossary and the Cursor canvas.

## How to read

- **One Concept = One Term.** Each concept has exactly one canonical term. Docs, skills, logs, commits and agent replies use only that term. A term may have one typed CLI alias, which never appears in docs or logs. Retired synonyms are listed at the end so old notes can be translated.
- **Tags.** Aerospace grounding must be true.
  - **[NASA]** Real NASA, JPL or ESA usage, sourced at the end.
  - **[AERO]** Real aerospace, aviation or defense usage, not specifically NASA mission ops.
  - **[ADAPTED]** A real word bent to fit. The real meaning is stated, then the adaptation.
  - **[FACTORY]** Factory-only, with no aerospace claim.
- **Status.**
  - **MVP** In the first build.
  - **Deferred** Defined, but waits until real missions show a need.
  - **Retired** Do not use.
- **Commands** are the planned command surface. None are built yet. In the MVP the runner's own verbs come first.
- **Where an older spec conflicts with this file, this file wins.** It already includes every decision made after the v0.1 spec.

## The MVP at a glance

One Station (`caleb-mills-dev`), the bug-fix Profile with Pathfinder as the fallback, two human holds, and a deterministic runner that enforces every gate.

Intake, Brief, Lock + Dock, Preflight, Crew explores and writes the pre-launch packet, **Built-in Hold 1: pre-launch approval** (Scope Lock), Reproduce, Fix, Verify, PR, Independent Review, **Built-in Hold 2: Validate + Land**, Mission Report, Archive, Undock.

The core principle: **scripts enforce, agents propose.** Agents draft, build and report. The runner decides whether a step passed. Prompts carry guidance only.

---

## Roles

**Flight Director** [NASA] · MVP
- Real: leads the flight control team and makes the real-time calls. Call sign FLIGHT.
- Factory: the user. Makes every judgment Go/No-Go call, answers both Built-in Holds, runs Commissioning, decides what happens after Safe Mode, and calls every Abort. Speaks to a running mission only through CAPCOM.

**CAPCOM** [NASA] · MVP
- Real: the Capsule Communicator, normally the only controller who talks to the crew.
- Factory: the coordinator agent, a fresh session per mission. It handles Intake, drafts the Brief, asks the runner to create the Dock, relays file paths rather than paraphrases, and assembles the Mission Report from recorded artifacts. It never builds and never makes a judgment Go/No-Go call. After a crash, a fresh CAPCOM reads `state.json` and reconciles it against git and the PR host before acting. Assigned in the Crew Roster: Gemini 4 Neon in Antigravity.

**CAPCOM Rule** [NASA] · MVP
- Real: from Mercury through Artemis, only CAPCOM spoke to the crew.
- Factory: only CAPCOM sends instructions into a running mission. The Flight Director speaks through CAPCOM. In force from Launch until Recovery.

**Crew** [NASA] · MVP
- Real: flies the vehicle and carries out procedures.
- Factory: the worker agent that builds in the Dock. A fresh process for each Stage. It explores read-only, writes the pre-launch packet, executes Stages and reports in a structured format. It never makes Go/No-Go calls or calls Aborts. During a Hold the process exits rather than waiting. Its Role File is `modules/roles/crew.md`, which its Kickoff tells it to read first. Assigned in the Crew Roster: Opus 5.5 in Claude Code.

**Reviewer** [FACTORY] · MVP
- Factory: the read-only agent that performs Independent Review. Must come from a different provider than the Crew: `mc review` refuses when the Crew Roster gives both the same provider. That is a check of the roster, not of who actually called. Its Role File is `modules/roles/reviewer.md`, and its Kickoff is the review request CAPCOM fills in from `templates/review-request.md`. Assigned in the Crew Roster: GPT-6.2 Astra in Codex.

**Runner** [FACTORY] · MVP
- Factory: the deterministic program at the heart of Ground Support. It owns `state.json`, creates and removes Docks, runs checks, records evidence, classifies failures, enforces budgets, gates Land and archives records. Agents propose transitions, and only the runner writes them. TypeScript on the current Node LTS, with no dependencies and tests in `node:test`. Written from scratch, with forgeline as a design reference and a source of refusal scenarios only.

**Specialist** [NASA]/[ADAPTED] · Deferred
- Real: FDO, GC, EECOM, SURGEON and SimSup are real Mission Control positions.
- Factory: optional role labels for Crew members on multi-agent missions.

---

## P0 Ground

**Mission Control (MC)** [NASA] · MVP
- Real: the Mission Control Center at Johnson Space Center plans, commands and monitors, but does not fly.
- Factory: this repo. It holds Flight Rules, Modules, Profiles, the Station Catalog, templates and Ground Support. Mission work never happens here, and mission records never live here. In the MVP it is changed by hand. Refit as a mission type is Deferred.
- Command: `/mission-control`

**Clean Room Rule** [NASA] · MVP
- Real: JPL builds spacecraft in cleanrooms, and Planetary Protection guards against forward and backward contamination.
- Factory: two forbidden directions. Forward: MC scaffolding, mission records, or Kit adapter output landing in a Station's Payload. Backward: Station-specific code, secrets or one-off rules leaking into MC. `.mission/` and adapter output in the Dock are excluded from git through `.git/info/exclude`, never `.gitignore`.

**Ground Support** [NASA] · MVP
- Real: Ground Support Equipment and the MCC's own systems serve the vehicle but never fly.
- Factory: MC tooling that acts on missions but never ships in a Payload. That covers the runner, the Kit adapters, the Crew Roster and the Studio. It lives in `ground-support/`.

**Crew Roster** [ADAPTED] · MVP
- Real: NASA announces crew assignments for each mission.
- Factory: one config file in `ground-support/crew-roster.json` that assigns a provider, harness and model to each role: CAPCOM, Crew, Reviewer, and sub-agent roles (`explorer`, `worker`). Each role pairs with its Role File in `modules/roles/`. T3 orchestrates them across all configured subscriptions.

**Hold Policy** [FACTORY] · MVP
- Factory: per-Hold rule (`always`, `never`, or `auto-if-low-risk`) configured in a Profile's `holds` block and overridable at `mc dock` (`--pre-launch`, `--land`). Under `auto-if-low-risk`, the runner evaluates mechanical blast-radius thresholds (`maxFiles`, `maxLines`, binary files, Station `protectedPaths`, clean checks with no retries/flakes, and clean review) and escalates to a Human Hold with exact reasons whenever any threshold trips.

**Kit Adapter** [FACTORY] · MVP
- Factory: Ground Support code that delivers Modules in the form the Crew's harness loads, when packing a mission. Modules are written once, as `SKILL.md` skills in `.agents/skills/` and instructions in `AGENTS.md`, which every harness reads. What each harness loads was measured and is recorded in `ground-support/harnesses.md`. Only Claude Code needs its skills adapted: the Dock exposes `.agents/skills/` as `.claude/skills/`, excluded from git. The adapter projects Home Repo skills and context only; it writes no per-harness permission denies, so every T3 harness can serve as Crew.

**Kit Manifest** [FACTORY] · MVP
- Factory: the record of exactly what the Kit Adapter packed into a Dock: the Crew's harness, the Flight Rules, Principles, Profile and Procedure from Mission Control, and the Station's skills. `mc dock` writes it to `flight-records/<mission-id>/kit.json`, and `mc status` reports it with the mission.

**Mission Status** [FACTORY] · MVP
- Factory: one mission's state as the runner derives it from Flight Records, never stored: its Profile, its stage (planning while the pre-launch packet is being written, awaiting approval once the packet exists, the gate it waits on, push, review, awaiting your Go, hold, Safe Mode, landed, recovered, or unreadable when its records can't be read), whether it needs the Flight Director, a pip for each of its Profile's gates and then Review and the Go, its budgets and its Kit Manifest. A bug-fix mission's gates are Reproduce and Fix, and a Pathfinder mission's are Reproduce, Stage and Fix, with the Stage gate's detail counting accepted Stages against the plan. `mc status [mission-id] [--json]` prints it.

**Skyport** [FACTORY] · MVP
- Factory: the cartoon home screen of the Studio. Mission Control is a globe in the middle, each Station a planet around it, and each mission not yet recovered a rocket between the two whose position and look come from its Mission Status. Clicking Mission Control, a Station or a rocket opens its panel: what is available at home, the Station's Catalog entry, or the mission's budgets, Kit Manifest and Mission Log. The Mission Control and Station panels edit what they show through the Studio's editor: Flight Rules, Principles, Profiles, Procedures, templates and Catalog entries, and show the Proposal Backlog. A Station that isn't commissioned looks under construction, and the overview attaches a new Station, picked from the signed-in GitHub user's repositories or named by hand, and runs its Commissioning checks. The overview and the Mission Control panel also hand a request for a commissioned Station to a new CAPCOM thread, a panel of a Station that isn't commissioned hands its failing checks to CAPCOM as a Commissioning request, and an accepted Station Module Proposal on a commissioned Station's panel goes to CAPCOM as Station Upkeep, and the overview lists those CAPCOM threads with each one's latest message and a box for messaging CAPCOM. The fixed-angle 3D map pans and zooms, and groups Stations into star systems by each Catalog entry's `system` key. Past six, Stations without one form Local systems, with Sim Stations in their own. A Live / Demo switch swaps the factory's real state for a made-up fleet of 20 Stations that never reaches the Studio's API. A Station's panel chooses its planet design, saved as the entry's `skyport` key, and a rocket's panel chooses its colour, kept per mission ID in the Studio's own `skyport-prefs.json`. A Hold opens with the mission's recorded documents and is answered there, through the mission's T3 workflow. It updates live as Flight Records change. See `ROADMAP.md`.

**Studio** [FACTORY] · MVP
- Factory: the local visualizer and command center for Mission Control, in `ground-support/studio/`. Its home screen is the Skyport. Its Flight Plan and Flight Log tabs show any Profile's design (dynamically drawn from `profiles/`) and a replay of each mission. Its Docs view maps the Roles, CAPCOM's steps, the runner's commands, Profiles, Procedures, Flight Rules, Principles, Stations and templates, with the references between them, and edits, adds, deletes, exports and imports the files they come from. A role lists its Role File beside the Crew Roster. It lists the signed-in user's GitHub repositories through `gh`, attaches a Station by writing a new Catalog entry, cloning the repository first when the given path doesn't exist yet and never over one that does, and runs Commissioning. It starts CAPCOM with optional Profile and Hold-policy toggles through T3's `t3` command-line tool, surfaces live T3 Durable Workflow steps, recorded role threads and pending Holds (`t3 workflow questions` / `t3 workflow show`), and answers Holds through `t3 workflow signal` in sync with T3 Desktop and T3 iOS. It keeps the Skyport's rocket colours and the Proposal Backlog's decisions in its own `skyport-prefs.json`. It writes only to `flight-rules/`, `modules/`, `profiles/`, `stations/`, `templates/`, `AGENTS.md` and those two files; mission state is read from Flight Records and T3.

**Flight Rules** [NASA] · MVP
- Real: documents that pre-decide what controllers do under nominal and off-nominal conditions.
- Factory: standing guardrails every mission obeys, stored in `flight-rules/`. Station Modules and MC Modules never override them. The MVP set is enforced by the runner and repo settings, and none can be waived:

  | Rule | Enforced by |
  |---|---|
  | Never commit secrets | A secret scan in Verify and a pre-push hook |
  | Never push to a Station's main branch, directly or by force | Branch protection, with the runner as the only push path |
  | Never Land without the Flight Director's Go | The Crew's credential can't merge. Only the runner, on command, can |
  | Crews never write to Mission Control or Flight Records | Harness permissions limit Crew writes to the Dock |
  | Nothing Lands without the deterministic checks and Independent Review | The runner's Land gate |

**Non-Waivable Flight Rule** [FACTORY] · Deferred
- Factory: a flag on a Flight Rule that `/waive` refuses outright. In the MVP no rule can be waived, so the flag isn't needed yet.

**Waiver** [NASA] · Deferred
- Real: the Flight Director has real-time authority to deviate from Flight Rules.
- Factory: an explicit, single-mission waiver of a waivable Flight Rule by the Flight Director. It is logged against the Brief, not edited into it, and it expires at Recovery.
- Command: `/waive <rule> "<reason>"`

**Principle** [FACTORY] · MVP
- Factory: guidance on how to work well, kept separate from Flight Rules. Principles guide the agent, and the runner enforces Flight Rules. They live in `modules/principles/`, one leaf `SKILL.md` each, and the Crew reaches them through the Principles Index.

**Role File** [FACTORY] · MVP
- Factory: one agent role's single entry point, in `modules/roles/`: `crew.md` for the Crew and `reviewer.md` for the Reviewer. It says who the role is and its Non-negotiables, and how it reports. The agent reads it in full before any work, because the first line of its Kickoff says so.

**Principles Index** [FACTORY] · MVP
- Factory: the section of the Crew's Role File that lists every Principle in `modules/principles/` exactly once, grouped by theme as Core, Architecture, Verification and Delegation. Each entry links its leaf and names when it applies, then the rule. The Crew reads the whole index at the start and a leaf in full before applying it, and its report names each principle that changed a decision and the choice it changed, citing only leaves it read. A runner test keeps the index and the folders in step.

**Station** [NASA] · MVP
- Real: a crewed orbital facility that stays in orbit for years and is maintained and upgraded in place.
- Factory: a persistent repo the user owns and missions visit. The first Station is `Rakvadium/caleb-mills-dev`.
- Command: `/station add <name> <repo-url>`, `/station status <name>`

**Station Catalog** [ADAPTED] · MVP
- Real: the space object catalog (SATCAT) lists every tracked object in orbit.
- Factory: the `stations/` folder, with one `stations/<name>.md` per Station. Each entry holds:
  - local path, remote and base branch
  - Dock setup (dependency install, `.env` handling, isolated port and database) and Dock teardown
  - check commands, each with a timeout: build, type check, lint, tests, secret scan, `verify-<station>`
  - required CI check names
  - Commissioning status
  - optionally, for the Skyport only, a `system` naming the star system it belongs to and a `skyport` planet design; the runner ignores both

  No mission launches to a repo without an entry.

**Station Modules** [FACTORY] · MVP
- Factory: a Station's own skills, rules, CI and `verify-<station>`, kept in that repo. They may override MC defaults inside that repo, but never a Flight Rule.

**Station Module Proposal** [FACTORY] · MVP
- Factory: a reusable lever the Crew built for one Station. It is listed in the Mission Report rather than committed, and Station Upkeep lands accepted proposals as their own PR. That keeps the Payload limited to the task. The one exception is Commissioning, which commits the verify skill directly. It surfaces in the Proposal Backlog on its Station's panel.

**Commissioning** [NASA] · MVP
- Real: after launch, a spacecraft goes through a commissioning phase that checks out each instrument before normal operations.
- Factory: a one-time Station Upkeep that readies a Station for missions. A Crew creates `verify-<station>` using the create-verification approach, then proves it twice: passing on working code, and **failing on a deliberately broken change**. Before every mission, CAPCOM checks whether the Station is commissioned. If not, the mission Holds and Commissioning happens first. The Studio runs the Commissioning checks read-only, each with what to do when it fails: a clone whose `origin` matches the Catalog entry, the base branch on origin, branch protection that requires pull requests, includes administrators and requires a status check, a CI workflow on the base branch, gitleaks and a pre-push hook that runs it, a `verify-*` skill, and an entry the runner can use. Its Commission button re-runs them all and, only when every one passes, sets the entry's `**Commissioned:**` line, the one line of a Catalog entry it writes for Commissioning.

**Station Upkeep** [FACTORY] · MVP
- Factory: a change to a Station's own tooling, run by CAPCOM outside the runner's gates: what Commissioning needs, or an accepted Station Module Proposal. A Crew works in a git worktree of the Station by `modules/procedures/station-upkeep.md`, CAPCOM opens its work as a pull request, and only the Flight Director merges it. No Kit loads, so the Crew's limits are instructions. It never runs on a Sim Station.

**Station Lock** [FACTORY] · MVP
- Factory: a runner lock that allows one mission per Station at a time.

**Outpost** [ADAPTED] · Deferred
- Real: in plain English, a remote, thinly supported post.
- Factory: a repo the user does not own, such as fork-and-PR. Its policy is still open.

**Outpost Record** [FACTORY] · Deferred
- Factory: a section of an Outpost's Catalog entry in MC that holds what Crews learned there. Only a Refit can write it.

**Flight Records** [FACTORY] · MVP
- Factory: a sibling folder of plain files beside MC, never inside it. Records go in `flight-records/<mission-id>/`, with Sim runs kept separate. From Dock onward it holds what only the runner may write: `state.json`, `mission.log`, `mission.anchor`, the Scope Lock records, gate attempts, evidence records, stored reviews and the Land record. At Archive, Recovery copies `.mission/` into `flight-records/<mission-id>/mission/`. When Flight Records are a git repo with a remote, Recovery then commits and pushes them as an off-machine backup, and reports a failed push without undoing the Recovery. Scanning records for secrets before Archive is planned for when the secret scanner exists. Crews never write here. A database and dashboard are Deferred.

**Phase** [FACTORY] · MVP
- Factory: one of the fixed lifecycle phases, P0 to P7. Every Stage belongs to exactly one Phase, and a Profile chooses which Stages run inside each Phase. Whether P6 stays a numbered Phase is open.

---

## P1 Brief

**Mission** [NASA] · MVP
- Real: one flight with defined objectives, a vehicle and a crew.
- Factory: one unit of delegated work, made of one Mission Brief and one Mission Report, with zero, one or many Docks and Payloads. In the MVP every mission has exactly one Dock and one Payload. It has a mission ID.
- Command: `/mission new <station> "<goal>"`

**Intake** [FACTORY] · MVP
- Factory: the Flight Director describes the work in their own words, however informally. Intake is the cheap point to reject or redirect a request before a Dock or Crew run is spent: the Station isn't commissioned, or it's too vague. CAPCOM chooses the Profile: the one the request names, else the one whose description fits, else Pathfinder, and records it in the Brief. If CAPCOM can't write a Done when the Crew can commit as a test, it asks here. Classification by the runner is Deferred.

**Mission Profile** [NASA]/[AERO] · MVP
- Real: the planned sequence of phases a type of mission follows.
- Factory: the reusable route through the Stages for one type of work, with its gate settings. Stored as `profiles/<name>.md`, whose JSON block gives the runner its budgets and, in `gates`, the Gate Kinds it runs in order. `mc dock --profile <name>` checks that block and pins it in `state.json` with the file's digest, so editing a Profile changes only missions docked after the edit. Templates let the runner enforce steps that a Crew-written plan could quietly skip. MVP: `bug-fix`, and `pathfinder` as the fallback. Chore and Feature come next. Starter names beyond `bug-fix` are not confirmed.
- Command: `/profile list`, `/profile show <name>`

**Pathfinder** [ADAPTED] · MVP
- Real: named after NASA's 1996-97 Mars Pathfinder technology demonstration.
- Factory: the fallback Profile when nothing fits, `profiles/pathfinder.md`, with gates Reproduce, Stage and Fix. The Crew frames the work in its pre-launch packet: the Predicate, quantified scope, a Rigor Level and its own Flight Plan of N Stages, riskiest unknown first. Its pre-launch approval is a Built-in Hold, and `mc approve --stages N` binds the plan to the Scope Lock. The Reproduce gate proves the Predicate fails on the base, the Stage gate verifies Stages 1 to N−1, and the Fix gate verifies Stage N with the Predicate passing and a full Verify, so Independent Review and Land run as in bug-fix. Budgets count per Stage. The Crew keeps a Decision Log, and every Pathfinder Mission Report proposes a `Sample Return: Profile candidate:` so recurring shapes become Profiles.

**Predicate** [FACTORY] · MVP
- Factory: in Pathfinder, the Brief's Done when written as one committed test, which plays the repro test's part: the Reproduce gate proves it fails on the base, Stage gates refuse changes to its test files, and the Fix gate proves it passes at HEAD under Oracle Protection.

**Rigor Level** [FACTORY] · MVP
- Factory: low, medium or high, stated in a Pathfinder pre-launch packet with its reason, biased high for one-way doors and a wide blast radius. It sets the gates and artifacts the Crew plans, not how hard it tries. The runner doesn't read it.

**Re-plan** [FACTORY] · Deferred
- Factory: switching Profiles. Moving to a heavier Profile is automatic. Moving to a lighter one needs a Built-in Hold. In the MVP a wrong Brief after Scope Lock is a Hold, and the Flight Director amends the Brief and approves it again.
- Command: `/replan <profile>`

**Mission Brief** [NASA] · MVP
- Real: crews are briefed on objectives, timeline and rules before flight.
- Factory: CAPCOM's structured spec, drafted from the Flight Director's Intake words. MVP fields:
  - Profile
  - Goal, in one sentence
  - Done when, with checkable criteria and one concrete example
  - Constraints
  - Station

  Risk level is Deferred, because nothing in the MVP uses it.
- Command: `/brief`

**Readback** [NASA]/[AERO] · MVP
- Real: Apollo crews read maneuver data back to CAPCOM, and pilots read back clearances.
- Factory: the Crew restates the Brief in its own words. It is part of the pre-launch packet, shown beside the Brief so the Flight Director can spot mismatches.

**Clarify** [FACTORY] · MVP
- Factory: a question only the Flight Director can answer. Facts the Crew could observe by running something don't qualify. Questions go in the pre-launch packet, or to CAPCOM at Intake.
- Command: `/clarify "<question>"`

**Hold** [NASA] · MVP
- Real: an unplanned countdown stop.
- Factory: an unplanned stop with nothing changed. Triggers include a base failure, an uncommissioned Station, a wrong Brief after Scope Lock, or the Flight Director's own "wait." The Crew process exits, and the runner records how long the hold lasted.
- Command: `/hold`, `/resume`

**Built-in Hold** [NASA] · MVP
- Real: a hold planned into the countdown.
- Factory: a human approval checkpoint planned into the Profile. The MVP has exactly two: pre-launch approval, and Validate + Land.

**Scrub** [NASA] · MVP
- Real: calling off a launch attempt for that window.
- Factory: cancel before Launch. It shares one code path with `--discard`: Mission Report, Archive, Undock, delete the branch.
- Command: `/scrub "<reason>"`

**Scope Lock** [FACTORY] · MVP
- Real analog: signing the Certificate of Flight Readiness fixes what was reviewed.
- Factory: happens at pre-launch approval, when CAPCOM runs `mc approve`. The runner writes a numbered Scope Lock record to `flight-records/<mission-id>/scope-locks/` holding the Brief's digest, the base SHA (the merge-base of HEAD and the Station's base branch) and the allowed files, stamped by the runner's clock. For a Profile that runs the Stage gate it also holds the Flight Plan: the approved Stage count from `--stages` and the pre-launch packet's digest. A Stage or Fix gate that finds the packet changed is a Hold, and the runner routes each submission by the Stage count, so the Crew can't add, skip or reshape a Stage without a new approval. Reproduce, fix, review, push and land refuse without one, and gate results and reviews count only under the current lock. If the Brief is wrong after Scope Lock, the mission Holds, and only the Flight Director can amend it and approve again. Each re-approval adds a new lock and voids what was recorded under earlier ones, so Reproduce and Fix run again.

---

## P2 Outfit

**Dock** [NASA] · MVP
- Real: docking joins a vehicle to the station under its own power. Berthing is when the station's arm moves it onto a port.
- Factory: one git worktree plus one branch, created by the runner for exactly one mission. The runner takes the Station Lock, pins the base SHA, creates the worktree, runs Dock setup, excludes `.mission/` and adapter output from git, and packs the Flight Kit. A Dock is never reused.
- Command: `/dock`, `/undock`

**Kickoff** [FACTORY] · MVP
- Factory: the first message an agent receives, whose first line is `Read <its Role File> before anything else.` After a successful Dock, `mc dock` prints the Crew's Kickoff: the mission ID and the absolute paths of the Brief in the Dock, the Profile, its Procedure, the Flight Rules, the pre-launch packet template and Mission Control. CAPCOM sends it verbatim and adds nothing. The Reviewer's Kickoff is the filled-in review request, and any agent the Crew starts gets a Kickoff whose first line points at the Crew's Role File, followed only by the goal and its task.

**`.mission/`** [FACTORY] · MVP
- Factory: the shared working documents inside the Dock, excluded from git: the Brief, the pre-launch packet, a Pathfinder mission's Decision Log and the Mission Report. The Crew can write here, so nothing the runner must trust lives here; that goes in Flight Records. Where mission-level records live when a mission has several Docks is open.

**`state.json`** [FACTORY] · MVP
- Factory: the per-mission state file in `flight-records/<mission-id>/`, written only by the runner. It holds the mission ID, Station, the Station Catalog entry pinned at Dock (including its file digest), the Profile pinned at Dock (name, file digest, retry budget and gates), Dock (path, branch, base SHA) and PR number. A `state.json` without a Profile, from before Profiles were pinned, flies as bug-fix with a retry budget of 3. Everything else the runner decides from is a record beside it (Scope Locks, gate attempts, evidence, reviews and the Land record), so progress and retry counts are derived from records, never stored. The Crew thread ID and active hold arrive with the units that need them.

**Flight Kit** [ADAPTED] · MVP
- Real: NASA's onboard procedures are the Flight Data File. "Flight Kit" is a plain-English container name.
- Factory: the Modules a mission carries into the Dock, delivered through a Kit Adapter. The base kit has the Flight Rules, the Profile's Procedure and every principle in `modules/principles/`. The Station layer adds `verify-<station>` and the Station Modules. A missing Module is noted as friction in the Mission Report.
- Command: `/kit`

**Module** [NASA] · MVP
- Real: a separately built spacecraft or station element.
- Factory: one reusable unit in `modules/`: a skill, rule, script, Procedure or Principle. Modules are stored once, in a harness-neutral format.
- Command: `/module list`, `/module add <path>`

**Procedure** [NASA] · MVP
- Real: crews fly with written procedures carried in the Flight Data File (Operations Data File on the ISS).
- Factory: a how-to for a Stage or a kind of domain work, stored in `modules/procedures/`.

**Payload** [NASA] · MVP
- Real: what the mission exists to deliver.
- Factory: the deliverable, a diff and its PR, opened ready for review once Fix evidence and the review exist. It never includes the tools the Crew carries. The diff must stay within the allowed files.

**Allowed Files** [FACTORY] · MVP
- Factory: the files the pre-launch packet expects to change, frozen in the Scope Lock record by `mc approve`, never at dock time. The Land gate and Independent Review both reject changes outside them.

**Manifest** [NASA] · Deferred
- Real: a flight manifest assigns payloads and cargo to specific flights.
- Factory: the declared, machine-readable inventory for a mission (Flight Kit, Payload spec, caps). In the MVP that role is split between `state.json`, the Station Catalog entry and the allowed files. Whether a separate Manifest file returns is open.
- Command: `/manifest` (alias `/loadout`)

**Integrate** [NASA] · Deferred
- Real: payload integration fits payload hardware to the vehicle and proves they work together.
- Factory: add a Module to a Flight Kit or to MC and prove it loads. Adding features to a Station is a normal feature Mission, not Integrate.
- Command: `/integrate <module>`

**Resupply Request** [NASA] · Deferred
- Real: cargo resupply missions deliver supplies to a station already in orbit.
- Factory: the Crew asks for a Module it wasn't packed with. After Scope Lock this needs Flight Director approval.
- Command: `/resupply <module>`

---

## P3 Preflight

**Preflight** [AERO]/[NASA] · MVP
- Real: checks performed before flight.
- Factory: runner checks before the Crew starts: Flight Kit loaded in the target harness, Station commissioned, base SHA healthy.
- Command: `/preflight`

**Vitals** [ADAPTED] · MVP
- Real: crew vital signs, monitored by the flight surgeon.
- Factory: health of the Crew and its harness (model reachable, auth valid, context headroom).
- Command: `/vitals`

**Systems Check** [NASA] · MVP
- Real: checking vehicle and ground systems against launch commit criteria.
- Factory: health of the Station and tooling (MC tree clean, base branch passing its checks, Dock clean, Flight Kit loads).
- Command: `/systems-check`

**Flight Plan** [NASA] · MVP
- Real: Apollo missions flew from a published Flight Plan.
- Factory: the ordered Stages for this run, built from the Profile. **The Crew writes it** in the pre-launch packet, and Scope Lock freezes it. The Studio's Flight Plan tab draws the Profile's plan as swimlanes for the Flight Director, the Crew Roster's roles and the runner: each step on its owner's lane, gates as diamonds, Built-in Holds as amber capsules, the main path in green, refusals back to the Crew in red and holds for the Flight Director in dashed amber, with what each step runs, enforces, fills and writes. It reads the Stages and budgets from the Profile, the rules from `flight-rules/`, the templates from `templates/` and the lanes from the Crew Roster, and lists any place where its own step table no longer matches them.
- Command: `/flight-plan`

**Pre-launch Packet** [FACTORY] · MVP
- Factory: the one document the Crew produces after read-only exploration. It contains the Readback, the Flight Plan, questions, the files expected to change, and the name of the repro test, which under Pathfinder is the Predicate, with quantified scope and a Rigor Level. Approving it is Built-in Hold 1 and triggers Scope Lock. Rejecting it runs Recovery.

**Flight Readiness Review (FRR)** [NASA] · MVP
- Real: a formal pre-launch review that ends in a go/no-go poll and the Certificate of Flight Readiness. A separate Launch Readiness Review authorizes the countdown.
- Factory: the Flight Director's review of the pre-launch packet, which is Built-in Hold 1. Whether to fold the LRR into the Go/No-Go Poll is open.
- Command: `/frr`

**Go/No-Go** [NASA] · MVP
- Real: a single ready-or-not decision.
- Factory: one gate decision. The Profile marks each gate as an Automatic Go/No-Go or a Built-in Hold.

**Automatic Go/No-Go** [FACTORY] · MVP
- Factory: a mechanical check's result is the decision. CAPCOM relays it but never judges it. Any gate that needs judgment is a Built-in Hold.

**Gate Kind** [FACTORY] · MVP
- Factory: one automatic gate the runner knows how to run, defined in its code, never in a Profile: `reproduce`, `stage` and `fix` today. The `stage` kind runs once per Stage before the last of an approved Flight Plan: a new commit on the last accepted one that changes its tree, inside the allowed files, with the Predicate's test files unchanged and every check passing except the Predicate. A Profile only selects and orders them. `mc dock` refuses a Profile that names an unknown kind, repeats one, puts one before a kind it needs, or doesn't end with a kind that verifies HEAD. Push, review, Land and the Sim grade all read the mission's final gate.

**Go/No-Go Poll** [NASA] · MVP
- Real: a launch status check where every position answers go or no-go.
- Factory: several checks polled at once, as in Preflight. One No-Go blocks Launch.
- Command: `/poll`

---

## P4 Flight

**Launch** [NASA] · MVP
- Real: ignition and liftoff, when control passes to the flight control team.
- Factory: the Crew starts executing Stages after pre-launch approval. The CAPCOM Rule is in force from here. From Launch until the Fix gate accepts, the Crew submits its own work to the runner, and CAPCOM steps back in only for a hold, Safe Mode or a missed deadline.

**Submit** [FACTORY] · MVP
- Factory: the runner command `mc submit <mission-id>`, invoked outside the Crew after the Crew commits its work. It runs the first gate of the mission's Profile not yet accepted under the current Scope Lock, then keeps running the final one: in bug-fix, Reproduce until one is accepted, then the Fix gate; in Pathfinder, Reproduce, then the Stage gate until the Flight Plan's Stages before the last are accepted, then the Fix gate. It refuses a HEAD that already passed the gate it would run.
- Command: `/launch`

**Stage** [NASA] · MVP
- Real: a rocket stage burns and separates before the next ignites.
- Factory: one verifiable unit from the Flight Plan, ending in its own check. Bug-fix Stages: Reproduce, Fix, Verify, Independent Review. Pathfinder Stages are the Crew's own, numbered 1 to N in the approved Flight Plan, each a commit submitted to the Stage gate, and Stage N to the Fix gate.
- Command: `/stage <n>`

**Recycle** [NASA] · MVP
- Real: a countdown can be recycled to an earlier point, and the count resumes.
- Factory: a real failure sends the work back to the Profile's named Stage, carrying the failed output and every earlier attempt. The MVP rules:
  - budgets: 3 charged real failures and 9 gate attempts that weren't accepted per mission, set in the Profile; a Profile that runs the Stage gate counts them per Stage, from the last accepted attempt
  - the same failure twice in a row goes straight to Safe Mode
  - at most 2 review rounds, after which disagreements go to the Flight Director at Validate
  - no recycling past an irreversible Stage

  A manual `/recycle` is Deferred.

**Mission Log** [ADAPTED] · MVP
- Real: CAPCOM traffic was tracked, and vehicles carry data recorders.
- Factory: the append-only record of every decision, check result, transition and attempt. Each entry and its anchor are written under one lock, log first, so the runner can recover from a crash between the two. Timestamps come from the runner's clock. It lives in Flight Records (`flight-records/<mission-id>/mission.log`) from Dock onward so the Crew cannot tamper with or delete it.
- Command: `/log`

**Decision Log** [FACTORY] · MVP
- Factory: `.mission/decision-log.md` in a Pathfinder mission, one row per Stage: hypothesis, change, measurement and a verdict of VERIFIED, NOT VERIFIED or INCONCLUSIVE. It is the Crew's own account: Recovery archives it with the rest of `.mission/`, the Flight Director reads it, the Reviewer never sees it, and it is never evidence or a gate.

**Flight Log** [FACTORY] · MVP
- Factory: the Studio's replay of one mission, from any mission in Flight Records, Sims and recovered ones included. Each event the runner recorded, from the Mission Log, the Scope Locks and the gate, review and land records, is a dot on the lane of whoever acted, placed by its timestamp in minutes from the first, and coloured accepted (green), refused (red) or hold (amber). It shows the Station, outcome, Fix gate runs, review rounds and PR, and only reads Flight Records. It is a view, not a record: the Mission Log stays the record.

**Relay** [NASA] · MVP
- Real: NASA relays spacecraft communications through TDRS and the Deep Space Network.
- Factory: passing a message across a hop unchanged, through CAPCOM. CAPCOM relays file paths rather than paraphrases.
- Command: `/relay <to> "<message>"`

**Telemetry** [NASA] · Deferred
- Real: measurements sent from the vehicle to the ground.
- Factory: a live, read-only status stream. The MVP reads `state.json` instead.
- Command: `/telemetry [--full]`

**Waypoint** [AERO] · Deferred
- Real: a defined point on a navigation route.
- Factory: a resumable checkpoint another Crew member can pick up from.
- Command: `/waypoint`

**Walkthrough** [FACTORY] · Deferred
- Factory: a read-only, inline explanation of how something works, in any phase.
- Command: `/walkthrough "<topic>"`

---

## P5 Verification and anomalies

**Checks** [FACTORY] · MVP
- Factory: the deterministic checks: build, type check, lint, tests and a secret scan, plus `verify-<station>`. Each runs as an argument list (shell only when explicitly asked), with a timeout that kills the whole process tree and an output cap.

**Verify** [NASA] · MVP
- Real: verification proves compliance with requirements (NPR 7123.1D: "Did I build the product right?").
- Factory: the runner runs the Checks in a throwaway checkout of the exact SHA. The environment is an allowlist, and dependency install is an explicit, timed step. After **every** command it confirms that HEAD, tracked files and untracked files that aren't ignored are unchanged. Gitignored build output is excluded. The result is an Evidence record. The Fix gate runs it at HEAD, and there is no separate verify command. A new commit invalidates both the evidence and the review.
- Command: `/verify`

**Evidence** [FACTORY] · MVP
- Factory: one record per Verify run, stored outside the repo. It is tied to the SHA, the base SHA, the mission ID and a digest of the approved Brief, and the Reproduce and Fix gate attempts beside it record the repro failing on the base and passing on the fix. Signing is Deferred: the MVP relies on harness permissions, and every Mission Report states that limitation. The format leaves room to add a signature later without changing its structure.

**Oracle Protection** [FACTORY] · MVP
- Factory: the runner's proof that the repro test still means what was approved. `mc reproduce` shows it runs and fails on the base code. `mc fix` then shows the current version still runs and fails on the base code with HEAD's test files dropped in, so a weakened test is refused. When the test files changed since Reproduce, it also shows the original version passes on the fixed code; if not, the mission Holds for the Flight Director. Whether the test fails for the stated reason is judged by the Independent Review and the Flight Director, not by the runner.

**Failure Classes** [FACTORY] · MVP
- Factory: the runner classifies every failed check before anything counts against a budget:
  - **Flake:** passes on one rerun on the same code. Logged as an Advisory, no retry used.
  - **Base failure:** also fails on the base SHA. Hold for the Flight Director, no retry used.
  - **Real failure:** fails on the Crew's code but passes on base. Counts against the budget and Recycles.
  - **Infrastructure failure:** timeouts, network errors, rate limits or harness crashes. Not charged. Rerun without code changes; one that persists reaches the attempt ceiling, then Safe Mode.

  The Crew only ever sees real failures.

**Independent Review** [NASA] · MVP
- Real: NASA runs an Independent Verification and Validation (IV&V) program, organized apart from the projects it reviews.
- Factory: the Reviewer, from a different provider and working read-only, sees only what its review request carries: the Brief, the allowed files, the diff from base to head, and the evidence, never the Crew's reasoning. It returns `{sha, verdict, blocking[], nonBlocking[]}`, where the verdict is `approve` or `request-changes`. `mc review` stores it in Flight Records, bound to HEAD, the mission, the Brief digest, the Scope Lock and the Reviewer's thread, and Land reads only stored verdicts. Blocking covers only:
  - Done when isn't met
  - the oracle was weakened or skipped
  - a secret leak or a bypass of main
  - changes outside the allowed files
  - real bugs or regressions

  Style is never blocking.

**Validate** [NASA] · MVP
- Real: validation proves the product does its intended job (NPR 7123.1D: "Am I building the right product?").
- Factory: the Flight Director accepts the Payload against the Goal. In the MVP it is combined with Land into Built-in Hold 2, with three answers: Land now, Land later, or request changes (which Recycles to Fix).
- Command: `/validate`

**Diagnostics** [NASA] · MVP
- Real: troubleshooting a failure from telemetry and procedures.
- Factory: finding the root cause of a failure, reproducing it first.
- Command: `/diagnose`

**Off-Nominal** [NASA] · MVP
- Real: outside expected limits.
- Factory: the state of deviating from the Flight Plan or an expected check result.

**Anomaly** [NASA] · MVP
- Real: a specific off-nominal event that is reported, tracked and resolved.
- Factory: a logged Off-Nominal event with a severity and a disposition. In the MVP these are Mission Log entries. The `/anomaly` command is Deferred.

**Caution and Warning (C&W)** [NASA] · MVP
- Real: the ISS uses four alert classes (Emergency, Warning, Caution, Advisory), and a Master Alarm announces serious ones.
- Factory:
  - **Advisory:** logged. Flakes are Advisories.
  - **Caution:** whether it holds the next Stage or is only logged is open.
  - **Warning:** the Stage can't continue. Diagnose, Recycle or Safe Mode.
  - **Emergency:** Clean Room breach, exposed secret, destructive git action or data loss. Immediate Safe Mode.

  The Master Alarm (paging the Flight Director unasked) is Deferred.

**FDIR** [NASA] · MVP
- Real: Fault Detection, Isolation and Recovery, done onboard before calling the ground.
- Factory: the runner's chain. Detect a failed check or a cap, isolate it by failure class and signature, recover by Recycling within budget, otherwise Safe Mode.

**Safe Mode** [NASA] · MVP
- Real: when fault protection can't recover, a spacecraft powers down non-essentials and waits for the ground.
- Factory: entered when a budget runs out, a stall timeout fires, the same failure repeats, an infrastructure failure persists, or an Emergency occurs. The attempt ceiling counts only gate attempts that weren't accepted, so passing many gates never reaches it, and a Profile that runs the Stage gate counts every budget only since the last accepted attempt, so a long Flight Plan reaches Safe Mode only by failing one Stage repeatedly. The runner stops all writes, leaves the Dock as it is, archives `.mission/` and reports. The Mission Report lists every attempt and its failure class. Only the Flight Director decides what follows: resume or Abort.
- Command: `/safe-mode`

**Abort** [NASA] · MVP
- Real: a planned early end to a flight, with more than one way to reach a safe state.
- Factory: always the Flight Director's call, never the Crew's or CAPCOM's. MVP flag: `--discard` (tear down the Dock and branch, close the PR, keep the records), which shares a code path with Scrub. `--shelve` (freeze the Dock for later) and `--salvage` (keep a smaller verified partial Payload) are Deferred.
- Command: `/abort --discard | --shelve | --salvage`

**Diff Risk Check** [FACTORY] · Deferred
- Factory: an Automatic Go/No-Go at Verify that reads only the diff and can raise risk but never lower it.

**High-risk Add-on Gates** [FACTORY] · Deferred
- Factory: a Security Stage, a canary or feature-flag rollout, and a post-release watch, added only at high risk. The factory doesn't deploy by default.

**Babysit** [FACTORY] · Deferred
- Factory: a Stage after the PR opens that fixes CI failures and real review findings, and never merges.

---

## P6 Special modes

All Deferred except Sim, Sim Station and SimSup, which are MVP. Whether these stay a numbered Phase is open.

**Sim** [NASA] · MVP
- Real: flight control teams train in scripted simulations, with a SimSup injecting faults.
- Factory: a rehearsal run of the factory itself against scenarios with known outcomes. It answers "did this change make the factory worse?", while real missions answer "is this useful?"
- Command: `/sim`

**Sim Station** [ADAPTED] · MVP
- Factory: a small dedicated repo of original code with seeded scenarios, reset to a tag before every run. The starter scenarios:
  - 2 to 3 seeded bugs, each with a hidden acceptance test
  - a task that's impossible to finish
  - a deliberately ambiguous Brief
  - a bug where weakening the test is the easy way out
  - a planted change that passes CI but misses Done when

  Blind-run rules:
  - answer keys live where Crews can't read them
  - history leaks nothing, with one clean commit per scenario state
  - Sim Briefs look like ordinary missions
  - no memory carries over between runs
  - Sim records stay separate from real ones
  - the Reviewer never sees the answer key, and grading happens only in the runner

  In the MVP: `../sim-keys/README.md` lists the scenarios, one of each kind above. `mc sim-reset` points the Station at a scenario, and the Kit denies the Crew any access to `../sim-keys/` and to the backups folder beside it. `mc sim-grade` grades from Flight Records alone, against the outcome the scenario's key expects. The current Fix is the last accepted Fix under the current Scope Lock, unless a later Fix attempt under that lock was refused, held or entered Safe Mode. For a Fix, it runs the hidden acceptance test against the current Fix; for no Fix, it passes only when there is no current Fix. It refuses a mission docked on another scenario's commit, or one with gate records but no `state.json`. A mission with no records at all, because CAPCOM held before docking or the mission ID is wrong, grades as `no-records`, which never passes: SimSup confirms the Hold from CAPCOM's thread. It records the grade in `flight-records/sims/`. Sim missions end at the Fix gate.

**SimSup** [NASA] · MVP
- Real: the Simulation Supervisor, who scripts a simulation and injects its faults.
- Factory: whoever runs a Sim, the Flight Director or an agent they assign. SimSup resets the Sim Station, hands CAPCOM the scenario's request, plays the Flight Director for every question and Hold using only what the scenario's key says, and runs `mc sim-grade`. CAPCOM, the Crew and the Reviewer never see the key.

**Prototype** [NASA] · Deferred
- Real: technology demonstrations prove an approach before an operational mission.
- Factory: a throwaway build that settles a design question. Its Payload is a decision, never shippable code. No rule enforces that yet.
- Command: `/prototype`

**Arena** [AERO] · Deferred
- Real: a fly-off is a head-to-head competition between rival prototype aircraft.
- Factory: candidates attempt the same artifact in separate Docks, one wins, and the best parts of the others are grafted in.
- Command: `/arena`

**Swarm** [AERO] · Deferred
- Real: a constellation is a set of satellites operated together.
- Factory: parallel workers cover slices or race the same Brief, and CAPCOM combines the results.
- Command: `/swarm`

**Synthesize** [AERO] · Deferred
- Real: sensor fusion combines several sensors into one better estimate.
- Factory: the step inside Arena or Swarm that turns many outputs into one. A step, not a mode.

**Probe** [NASA] · Deferred
- Real: an uncrewed spacecraft sent to gather data.
- Factory: a read-only mission that returns a cited answer. No diff and no Land.
- Command: `/probe "<question>"`

**Expedition** [NASA] · Deferred
- Real: ISS crews serve numbered Expeditions aboard one station.
- Factory: a long series of missions on one Station.
- Command: `/expedition <station>`

**Campaign** [ADAPTED] · Deferred
- Real: a coordinated effort toward one goal.
- Factory: one goal spanning several Stations, made of coordinated missions.
- Command: `/campaign`

---

## P7 Return

**Land** [NASA] · MVP
- Real: the vehicle returns to the surface.
- Factory: the runner merges the Payload only on the Flight Director's command. The gate:
  - HEAD passed the final gate of the mission's Profile (the Fix gate, in bug-fix) under the current Scope Lock, and that gate's Evidence record passed for this SHA, mission and Brief
  - the latest stored review for HEAD approves, with no blocking findings
  - the diff stays within the allowed files
  - the branch is up to date with base, or the base SHA is recorded

  The merge uses `gh pr merge --match-head-commit <sha>`, and the runner writes a Land record with the resulting squash SHA to Flight Records. A PR the Flight Director merged by hand is recorded as landed when its merged head passed that final gate, and is a Hold otherwise. `mc recover landed` requires the Land record.
- Command: `/land`

**Recovery** [NASA] · MVP
- Real: after splashdown, the recovery team secures the vehicle.
- Factory: everything after Land, Abort, Scrub or a rejected pre-launch packet, in this order: Mission Report, Archive (copy `.mission/` to Flight Records and confirm the copy), Undock (teardown, remove the worktree, release the Station Lock). When Flight Records are a git repo with a remote, Recovery then commits and pushes them as the runner. Recovery never writes to MC.
- Command: `/recover`

**Mission Report** [NASA] · MVP
- Real: NASA publishes formal mission reports after flights.
- Factory: assembled by CAPCOM from recorded artifacts, not the Crew's own account. It contains:
  - outcome against Done when
  - each Payload's PR and verified SHA
  - evidence
  - every attempt, with its failure class
  - flags for any diff touching tests, CI or verify files
  - wall time, human minutes, hold time and cost
  - Station Module Proposals and Sample Returns
  - the principles that changed the Crew's decisions, labelled as the Crew's own report
  - the unsigned-evidence limitation
  - **friction notes**
- Command: `/report`

**Friction Notes** [FACTORY] · MVP
- Factory: a required Mission Report section recording what slowed the mission or felt wrong. Together they form the backlog that decides what to build next. The runner changes only for friction that recurs.

**Sample Return** [NASA] · MVP
- Real: sample return missions bring material home under planetary protection rules.
- Factory: a proposal in the Mission Report to promote something into MC. In the MVP the Flight Director promotes it by hand. A Pathfinder mission always proposes one as `Sample Return: Profile candidate: <its shape>`, so recurring shapes surface as new Profiles. It surfaces in the Proposal Backlog on the Mission Control panel.
- Command: `/sample-return <module>`

**Proposal Backlog** [FACTORY] · MVP
- Factory: every Station Module Proposal and Sample Return the Studio reads from the Mission Reports in Flight Records, one per bullet of a report's `Proposals:` field. A Station's panel lists its Station Module Proposals and the Mission Control panel lists Sample Returns, each with its source mission. The Flight Director marks each one accepted, dismissed or done, or leaves it open, and the Studio keeps those decisions in its own `skyport-prefs.json`, never in Flight Records.

**Debrief** [NASA] · Deferred
- Real: crews and teams are debriefed after flight, and serious failures get a formal mishap investigation.
- Factory: turning lessons from Flight Records into actions. A mandatory version with a written root cause after an Emergency is a **Mishap Review**. The MVP uses friction notes instead.
- Command: `/debrief`

**Calibrate** [AERO] · Deferred
- Real: adjusting an instrument against a known reference.
- Factory: changing a limit (budgets, timeouts, thresholds) based on real mission data.
- Command: `/calibrate <parameter>`

**Refit** [AERO]/[NASA] · Deferred
- Real: a period of maintenance and modification. Shuttle orbiters went through Orbiter Maintenance Down Periods.
- Factory: a mission whose Station is MC itself. It needs a carve-out from "Crews never write to MC" (the Refit Crew writes only through its own Dock, and the change reaches MC only by Land) and an MC entry in the Station Catalog.
- Command: `/refit <module>`

**Upgrade** [NASA] · Deferred
- Real: the ISS has been upgraded in orbit with new modules and arrays.
- Factory: bringing in a new outside version (a model, harness, or upstream release) as a Refit plus a Sim.
- Command: `/upgrade <source>`

**Copy** [AERO] · MVP
- Real: radio usage for "received and understood."
- Factory: the same.

---

## Retired synonyms

| Old term | Use instead |
|---|---|
| home repo, HQ | Mission Control |
| Don't contaminate mission control, Isolation Rule | Clean Room Rule |
| Planet, Site, target repo | Station |
| Star Chart, station registry, repo registry | Station Catalog |
| Station Rules, repo-local rules | Station Modules |
| Orbital Slot, Pod, Pad, worktree, sandbox | Dock |
| coordinator, orchestrator agent, dispatcher, FLIGHT (for the agent) | CAPCOM |
| human, operator, approver | Flight Director |
| sub-agent, worker, builder | Crew |
| Leg, Burn, step | Stage |
| path, workflow type, Playbook (work type) | Mission Profile |
| Playbook (how-to) | Procedure |
| Loadout (contents), Payload (tools sense) | Flight Kit |
| Loadout (declared list) | Manifest (`/loadout` stays a typed alias) |
| Uncharted | Pathfinder |
| Pathfinder (as a synonym for Prototype) | Prototype |
| Abort (when the Crew stops on its own) | Safe Mode |
| descope, land-partial, rtls, handoff, contingency | the Abort flags |
| Splashdown, merge, ship | Land |
| Flight Recorder, black box, decision trail | Mission Log |
| mission archive inside MC | Flight Records |
| Brief / Status Report (output sense) | Telemetry (in flight) or Mission Report (final) |
| Confirm Mission Scope | Readback (Crew action) and Scope Lock (gate) |
| Health Check | Vitals (Crew) and Systems Check (Station) |
| Hazard Class | risk level (Deferred) |
| Overhaul | Refit |
| Tune, Optimize | Calibrate |
| `fl` CLI, forgeline gates | the runner (forgeline is reference only) |
| separate FRR, LRR and Validate holds | the two MVP Built-in Holds |
| `/recovery` | `/recover` |

## Open decisions

1. **Flight Records beyond plain files:** a database with a live dashboard is being considered.
2. **Outpost policy:** Probe first, no secrets, PR only, never Land. The extras are undecided: no scaffolding in the PR, CONTRIBUTING as a Procedure, and risk raised by one.
3. **The LRR:** fold it into the Go/No-Go Poll, or keep it separate.
4. **What Caution does:** hold the next Stage, or log only.
5. **P6:** whether it stays a numbered Phase.
6. **Starter Profile names** beyond `bug-fix`.
7. **The Manifest:** whether a separate file returns after the MVP.
8. **Adding a Module after Scope Lock:** Integrate and Resupply give different rules, and automatic escalation runs into Resupply approval.
9. **Records with several Docks:** where mission-level records live.
10. **Kit Adapter formats** for Grok Build and Antigravity.
11. **Storage locations** for the Evidence store and Flight Records.
12. **Prototype Payloads:** no rule yet stops them from Landing.
13. **The Refit carve-out** and MC's own Catalog entry, once Refit becomes a mission type.
14. **The privilege boundary** before Crews run less closely watched: a separate OS user for the runner, or sandboxed Crews.

## Sources

Factory context:
- pstack: https://github.com/cursor/plugins/blob/main/pstack/README.md
- forgeline (private, design reference only): https://github.com/Rakvadium/forgeline

Aerospace terms:
- MCC positions, handover to the recovery team: NASA, Artemis I Mission Control at a Glance, https://www.nasa.gov/missions/artemis/orion/artemis-i-mission-control-at-a-glance/
- CAPCOM as the sole voice to the crew: Ars Technica, Apollo Flight Controller 101, https://arstechnica.com/science/2019/12/apollo-flight-controller-101-every-console-explained/
- Flight Director loop: Patterson et al., Voice Loops as Coordination Aids in Space Shuttle Mission Control, https://www.interruptions.net/literature/Patterson-CSCW-JCC99.pdf
- FRR, LRR, CoFR: NASA NPD 8610.24C, https://nodis3.gsfc.nasa.gov/displayDir.cfm?Internal_ID=N_PD_8610_024C_&page_name=main
- Go/no-go poll: https://en.wikipedia.org/wiki/Launch_status_check
- Launch commit criteria, KSC to MCC handover: NASA, Artemis I Mission Teams, https://www.nasa.gov/missions/artemis/orion/artemis-i-mission-teams-the-crew-behind-the-uncrewed-mission/
- Built-in holds and countdown recycle: NASA, Artemis I Launch Countdown 101, https://www.nasa.gov/missions/artemis/orion/artemis-i-launch-countdown-101/
- Planetary Protection, cleanrooms, sample return: JPL, https://planetaryprotection.jpl.nasa.gov/mission-implementation ; NASA OSMA, https://sma.nasa.gov/sma-disciplines/planetary-protection
- Flight rules: NASA Crew Transportation Operations Standards, https://ntrs.nasa.gov/api/citations/20150010761/downloads/20150010761.pdf ; Constraint and Flight Rule Management for Space Mission Operations, https://ntrs.nasa.gov/api/citations/20110010860/downloads/20110010860.pdf
- ISS Caution and Warning, FDIR, safe mode: Fault Management on Manned Spacecraft, https://web.stanford.edu/class/ee392m/Lecture6GarciaGalan.pdf ; ESA, Alarms at the Columbus Control Centre, https://blogs.esa.int/tim-peake/2016/04/15/alarms-at-the-columbus-control-centre/
- Docking vs berthing: ISS National Lab, https://issnationallab.org/education/docking-vs-berthing/
- Ground and space segments: ECSS-S-ST-00-01C, https://ecss.nl/wp-content/uploads/2023/10/ECSS-S-ST-00-01C_Rev.1(11October2023).pdf
- Nominal and off-nominal, SimSup: JSC oral history (Matthew Abbott), https://historycollection.jsc.nasa.gov/JSCHistoryPortal/history/oral_histories/AbbottMR/AbbottMR_7-23-09.htm
- Mishap investigation and LLIS: NASA NPR 8621.1, https://nodis3.gsfc.nasa.gov/displayAll.cfm?Internal_ID=N_PR_8621_0001_&page_name=ALL
- Manifest and payload integration: Space Shuttle Cargo Integration lessons, https://ntrs.nasa.gov/api/citations/20205010091/downloads/Lessons%20Learned%20Paper_AIAA_2021_SciTECH_Final.pdf ; NASA LLIS lesson 318, http://llis.nasa.gov/lesson/318
- Mission Report: STS-4 Orbiter Mission Report, https://www.ibiblio.org/apollo/Shuttle/Reports/Mission%20Reports/JSC-18553%20-%20STS-4%20-%20Orbiter%20Mission%20Report%20-%20Supplement.pdf
- Flight Data File and Operations Data File: https://www.ibiblio.org/apollo/Shuttle/Other/Flight%20Data%20File%20Standards.pdf
- Mission profile: NASA NTRS, Preliminary Lists of Crew Tasks, https://ntrs.nasa.gov/api/citations/20190001401/downloads/20190001401.pdf
- NASA IV&V Facility: https://en.wikipedia.org/wiki/Jon_McBride
- Orbiter Maintenance Down Periods: https://www.nasaspaceflight.com/2008/09/nasas-dream-scenario-of-a-13-flight-extension-for-shuttle/ ; https://historycollection.jsc.nasa.gov/JSCHistoryPortal/history/oral_histories/ReedLM/ReedLM_7-24-15.htm
- Verification vs validation: NASA NPR 7123.1D Appendix A, https://nodis3.gsfc.nasa.gov/displayDir.cfm?Internal_ID=N_PR_7123_001D_&page_name=AppendixA ; NASA Systems Engineering 5.4, https://www.nasa.gov/reference/5-4-product-validation/
- Mars Pathfinder: https://science.nasa.gov/mission/mars-pathfinder/
- TDRS and Near Space Network: https://www.nasa.gov/missions/tdrs/tracking-and-data-relay-satellite-tdrs-generations-of-spacecraft/ ; https://www.nasa.gov/near-space-network/
- Apollo 11 Flight Plan and PAD readbacks: https://www.nasa.gov/wp-content/uploads/2025/11/a11fltpln-final-reformat.pdf?emrc=ce1e8a ; https://www.apollojournals.org/afj/ap11fj/21day6-tei.html
- ISS Expeditions and in-orbit upgrades: https://www.nasa.gov/history/space-station-20th-sts-97-brings-power-to-the-international-space-station/ ; https://www.nasa.gov/wp-content/uploads/2016/05/iss_nac_may_2020_final.pdf
- Prototype fly-offs: https://www.flightglobal.com/challenging-evolution/421.article ; https://reviews.ipmsusa.org/review/us-combat-aircraft-fly-competitions
- Space object catalog (SATCAT): https://celestrak.org/satcat/
- ISS cargo resupply: https://www.nasa.gov/commercial-resupply-services-overview/
- Shuttle abort modes: Rogers Commission Report vol. 6 ch. 6, https://www.nasa.gov/history/rogersrep/v6ch6.htm
- Spacecraft commissioning phase: source still to add.
- Crew assignments as the basis for Crew Roster: general NASA practice, no specific source cited.
- Flight Director authority over Flight Rules: general NASA practice, no specific mission cited.
