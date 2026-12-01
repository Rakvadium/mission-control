# Review request

CAPCOM fills this in and sends it as the Reviewer's first message, with every path absolute. It carries nothing from the Crew.

```text
Read <Mission Control>/modules/roles/reviewer.md before anything else.
Mission:        <mission-id>
SHA:            <HEAD, which passed the Fix gate>
Brief:          <the Dock>/.mission/brief.md
Allowed files:  <the allowed files from the current Scope Lock>
Diff:           git -C <the Dock> diff <Scope Lock base SHA> <SHA>
Fix evidence:   <the Fix evidence path>
```
