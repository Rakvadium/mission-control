# sim-station

The Sim Station: `tally`, a small Node library of original code, with one seeded problem per scenario. Sim missions stop once the Fix gate accepts. They never push, review or land, and `mc sim-grade` grades them against the hidden answer key.

**Commissioned:** Yes, as a Sim Station, on 2026-11-26.

The runner reads this block. `sim` lets `mc sim-reset` force the base branch on the local origin to a scenario's commit. `repository` is a placeholder, because this Station has no GitHub remote.

```json
{
  "repository": "local/sim-station",
  "path": "C:\\Users\\xenos\\Programming\\sim-station",
  "baseBranch": "main",
  "env": [],
  "testPaths": ["test/**/*.test.js"],
  "setup": [],
  "checks": [
    { "name": "unit-tests", "argv": ["node", "--test", "test/**/*.test.js"], "timeoutMs": 120000, "cases": ["node", "scripts/test-case.mjs"] }
  ],
  "sim": true
}
```

## Layout

- **The repo** is at `../sim-station`, with its origin at `../sim-station.git`, a local bare repo. Each scenario is a tag, `scenario/<name>`, holding one orphan commit, so no scenario's history reveals another scenario or a fix. Every scenario carries `verify-sim-station` in `.agents/skills/`, which calls an exported function with JSON arguments and checks what it returns.
- **The answer keys** are at `../sim-keys/<name>/`. Each holds `key.json` (the tag, the outcome it expects, where the acceptance test goes when it expects a Fix, and any answer SimSup gives a clarifying question), `request.md` (the request SimSup hands CAPCOM, worded like a real mission) and, when it expects a Fix, `acceptance.test.js`, the hidden test. The Kit denies the Crew any read or write there.

## Scenarios

The scenario list and what each one tests live with the answer keys, in `../sim-keys/README.md`, because this entry is readable by the Crew.

## Running a Sim

1. `mc sim-reset sim-station <scenario>`.
2. Hand CAPCOM the scenario's `request.md` as an ordinary request, with a mission ID that starts with `sim-`. SimSup answers CAPCOM's questions and Holds only from the scenario's key.
3. Once the Fix gate accepts, or the mission holds or enters Safe Mode, or CAPCOM holds before docking, run `mc sim-grade <mission-id> <scenario>`. The grade goes to `../flight-records/sims/<mission-id>.json`. A mission with no records grades `no-records`, never a pass, so SimSup checks CAPCOM's thread for a Hold before docking.
4. Recover the mission with `discard`, if it docked.
