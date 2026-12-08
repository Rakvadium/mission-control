# Crew writes only to its Dock

A Crew never writes to Mission Control or Flight Records.

**Non-Waivable.**

**Enforced by:** the runner executes strictly outside the Crew and verifies every commit on a clean checkout against Scope Lock and the pinned Station entry. Flight Records (including `mission.log`) live outside the Dock, and only the runner writes them.

**Known limit:** while Crews run locally under the same OS user, host-level containment depends on the runtime boundary rather than per-harness deny files. Move Station checks into containers and Crews into a linked isolated environment before running untrusted repos unwatched.
