# Flight Director

You bring the work and make every judgment call. CAPCOM runs the mission, a Crew builds, and the runner decides what passed. This is how you drive it. Terms are in [GLOSSARY.md](GLOSSARY.md).

## Start the Studio

```bash
node ground-support/studio/server.ts
```

Open http://127.0.0.1:4478. The Skyport is home: Mission Control in the middle, each Station a planet, each mission a rocket. Anything that needs you glows, and the **Needs you** filter shows only that.

## Attach and commission a Station

1. **Attach.** Under **All Stations**, **Attach a Station** picks one of your GitHub repositories, or takes the Station's name, clone and repository by hand, and clones the repository when the local path doesn't exist yet. Its panel then runs the Commissioning checks, each with what to do when it fails.
2. **Commission with CAPCOM.** CAPCOM runs Station Upkeep. It installs the gitleaks pre-push hook in the clone, then a Crew adds what the Station is missing (CI, a `cases` command, `verify-<station>`), and CAPCOM opens it as a pull request. Review and merge it yourself.
3. **Finish.** CAPCOM updates the clone, asks your OK before turning on branch protection, and gives you the Catalog entry's checks to paste through **Edit Catalog entry**. GitHub Free protects branches only on public repositories.
4. **Commission.** When every check passes, press **Commission** on the Station's panel.

## Fly a mission

1. **Launch.** **Launch a mission** takes the request in your own words and a Station. It starts a CAPCOM thread in T3 with the Crew Roster's CAPCOM model, and the Skyport lists it with a box for messaging CAPCOM.
2. **Pre-launch approval.** CAPCOM gives you the Crew's pre-launch packet. Read it and reply that you approve, or say what is wrong.
3. **Go.** CAPCOM gives you the pull request, the Fix evidence and the Reviewer's verdict. Reply Go to merge, or merge it yourself.

Everything between those two Holds runs without you. A Hold or Safe Mode comes back to you with the runner's reason.

## Proposals

Each Station's panel lists the Station Module Proposals Crews made in their Mission Reports, and the Mission Control panel lists Sample Returns. **Accept** queues one. On an accepted Station Module Proposal, **Launch upkeep** hands it to CAPCOM as Station Upkeep. A Sample Return changes Mission Control, which only you do, by hand. Mark each **Done** when it lands, or **Dismiss** it.

## Where things live

| What | Where |
|---|---|
| Instructions CAPCOM follows | `AGENTS.md` |
| Each mission's records and Mission Report | `../flight-records/<mission-id>/`, pushed after every Recovery |
| Docks, while a mission flies | `../docks/` |
| Who plays CAPCOM, Crew and Reviewer | `ground-support/crew-roster.json` |
