# Crew writes only to its Dock

A Crew never writes to Mission Control or Flight Records.

**Non-Waivable.**

**Enforced by:** the Kit's permission denies, measured in `ground-support/harnesses.md`: the harness refuses its own writes outside the Dock and into Mission Control, Flight Records and its settings, plus `git push`, `gh` and `mc.ts`. The runner refuses every gated command once those settings change.

**Known limit:** in the MVP, the runner and the Crew run as the same OS user, so these permissions are the only boundary, and they don't reach programs the Crew runs or the Station's checks: both were measured writing into Mission Control. Every Mission Report states this. Move the runner to its own OS user, or sandbox the Crew, before running Crews unwatched.
