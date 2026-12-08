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
- **The Kit projects Home Repo skills and context only.** It does not write per-harness permission deny configs; engineering rigor is enforced outside the Crew by the runner on clean checkouts, and OS isolation is handled at the runtime boundary (containerized checks or a linked environment).
