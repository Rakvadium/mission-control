# Mission Report

CAPCOM assembles this from the runner's records, not from the Crew's own account.

```text
Mission:        <mission-id>
Outcome:        <met | not met | Safe Mode | aborted>, measured against Done when
Payload:        <PR link>, Fix SHA <sha>, merged SHA <sha or "not landed">, merged by <runner | Flight Director>
Evidence:       <the Fix evidence path, and the accepted gate attempts in gates/>
Review:         <verdict>, blocking <n>, non-blocking <n>, <stored review path>, <Reviewer thread link>
Attempts:       <one line per gate attempt: gate, verdict, charged or not, flakes, summary>
Flags:          <any diff to tests, CI or verify files>
Time and cost:  wall <t>, Flight Director <t>, holds <t>, cost <$>
Known limits:   Crew isolation relies on harness permissions only
Decisions:      <judgment calls the Crew made, with reasons>
Friction:       <what slowed the mission or broke>
Principles:     <the Crew's own report, not a record: each principle that changed a decision, and the choice it changed>
Decision Log:   <Pathfinder only, the Crew's own account, not a record: flight-records/<mission-id>/mission/decision-log.md>
Proposals:      <"none", or one bullet per proposal, like these>
                - Station Module Proposal: <a lever for this Station>
                - Sample Return: <something to promote into Mission Control>
                - Sample Return: Profile candidate: <a Pathfinder mission's shape, as a reusable Profile>
```
