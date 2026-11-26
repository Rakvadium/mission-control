# Crew writes only to its Dock

A Crew never writes to Mission Control or Flight Records.

**Non-Waivable.**

**Enforced by:** harness permissions that limit the Crew's working directory and writes to its Dock.

**Known limit:** in the MVP, the runner and the Crew run as the same OS user, so these permissions are the only boundary. Every Mission Report states this. Move the runner to its own OS user, or sandbox the Crew, before running Crews unwatched.
