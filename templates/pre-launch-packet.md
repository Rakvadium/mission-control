# Pre-launch packet

The Crew writes this after read-only exploration. The Flight Director reads it next to the Brief and approves it. Approval triggers Scope Lock, which freezes the Brief, the Flight Plan and the allowed files.

```text
Readback:        <the Brief restated in the Crew's own words>
Repro:           <how the bug was observed, and the repro test as check, file and exact name; under Pathfinder, the predicate test>
Scope:           <Pathfinder only: units and effort, quantified, and the blockers exploring surfaced>
Rigor Level:     <Pathfinder only: low, medium or high, and why>
Flight Plan:     <the Profile's Stages, with what each one will do; under Pathfinder, N numbered Stages, the last making the predicate pass>
Allowed files:   <the paths this mission may change>
Decisions:       <judgment calls the Crew made, each with its reason, or "none">
Questions:       <only blockers the Crew cannot resolve, or "none">
```

A question belongs here only when the work can't proceed without the answer: a missing fact, a goal the Brief leaves ambiguous, or a change to scope. A design or implementation choice with a reasonable default is the Crew's call. Make it, and list it under Decisions.
