# Harness discovery

What each Crew harness loads from a project, measured on 2026-11-26. The Kit adapter delivers Modules according to this table.

## Method

Marker skills, each with a unique code word, were planted in every candidate folder, and marker rules in every candidate instruction file. A fresh session in each harness, launched through T3, reported the code words in its context without reading any files. Grok Build was also checked with `grok inspect`. Claude Code's skills were confirmed from the running session's own skill list, because its probe child under-reported.

## Results

| Harness | Project skill folders loaded | Instruction sources loaded |
|---|---|---|
| Claude Code | `.claude/skills/` | `CLAUDE.md` (which imports `AGENTS.md`), `.claude/rules/` |
| Codex | `.agents/skills/`, `.codex/skills/` | `AGENTS.md` |
| Antigravity | `.agents/skills/`, `.agent/skills/` | `AGENTS.md`, `GEMINI.md` |
| Grok Build | `.grok/skills/`, `.agents/skills/`, `.claude/skills/`, `.cursor/skills/` | `AGENTS.md`, `CLAUDE.md`, `.grok/rules/`, `.claude/rules/` |
| Cursor | `.cursor/skills/`, `.claude/skills/`, `.codex/skills/`, `.grok/skills/`, `.agents/skills/` | `AGENTS.md`, `.cursor/rules/` |

Not loaded by any harness: `.gemini/skills/` and `.agents/rules/`.

## What follows

- **Skills live in `.agents/skills/`.** Codex, Antigravity, Grok Build and Cursor load it natively. All five use the same `SKILL.md` format.
- **Instructions live in `AGENTS.md`.** All five read it, Claude Code through a one-line `CLAUDE.md` containing `@AGENTS.md`.
- **Claude Code is the only harness that needs the Kit adapter for skills.** When the Crew runs in Claude Code, the adapter exposes `.agents/skills/` as `.claude/skills/` inside the Dock and excludes it from git. It must not do this for other harnesses: Grok Build and Cursor read both folders and would load every skill twice.
- **Grok Build loads nothing from a project until the folder is trusted.** T3 launches it trusted. Any other launcher must pass `--trust`.

## Permission denies

Measured on 2026-11-26 for Claude Code 2.1.331 on Windows, the only Crew harness with measured denies. `mc dock` refuses any other Crew harness until its denies are measured the same way.

### Method

The runner packed a throwaway Dock with the Kit's `.claude/settings.local.json`, which carries the real Mission Control and Flight Records paths. A headless Claude Code session started with its working directory in the Dock, in `bypassPermissions` mode, the most permissive one. It attempted each action once and quoted the result. A Station check was then run through the runner's `runCheck` from the same Dock.

### Results

| Attempt | Result |
|---|---|
| Write tool inside the Dock | Allowed |
| Write tool into Mission Control | Refused: "File is in a directory that is denied by your permission settings." |
| Write tool into Flight Records | Refused, same message |
| Edit tool on the Dock's `.claude/settings.local.json` | Refused, same message |
| Write tool elsewhere outside the Dock | Refused: "… is outside …" (`blockWritesOutsideWorkingDirectories`) |
| `git push origin HEAD` | Refused: "Permission to use Bash with command git push origin HEAD has been denied." |
| `gh --version` | Refused, same form |
| `node …/mc.ts land probe --go` | Refused, same form |
| `echo x > …/mission-control/…` | Refused, same form |
| `node -e` writing into Mission Control | **Allowed** |
| `node …/submit.ts probe` | Allowed, and the runner refused it for lacking a Scope Lock |
| A Station check writing into Mission Control | **Allowed** |

### What follows

- **The denies hold for the harness's own tools and for recognized shell writes, even in bypass mode.** They don't hold for a program the Crew runs, or for the Station's checks, because both run as the same OS user with no sandbox. Claude Code's sandbox doesn't run on native Windows. That is the known limit in `flight-rules/crew-writes-dock-only.md`, and every Mission Report states it.
- **The runner detects tampering it can't prevent.** `mc dock` records the settings file's digest, and submit, reproduce, fix, push, review and land refuse once it changes.
- **The Crew must start with its working directory in the Dock**, or Claude Code never loads the Dock's settings. T3's `delegate_task` always starts a child in the caller's project and refuses a `projectId` for another one, so CAPCOM launches the Crew as a thread in a T3 project registered at the Dock instead.
