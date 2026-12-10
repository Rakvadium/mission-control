import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Context } from "../runner/cli.ts";
import { readStation } from "../runner/catalog.ts";
import { appendEntry } from "../runner/mission-log.ts";
import { fixtureRepo } from "./fixture.ts";
import { buildGraph } from "./graph.ts";
import { commissioningStates, homeInventory, missionDetail, stationCatalog } from "./skyport.ts";

test("the Station Catalog reads each entry's description, Commissioning, checks and skills, and reports an entry the runner can't read", () => {
  const root = mkdtempSync(join(tmpdir(), "skyport-"));
  const stationPath = join(root, "site");
  mkdirSync(join(stationPath, ".agents", "skills", "verify-site"), { recursive: true });
  mkdirSync(join(stationPath, ".agents", "skills", "deploy"), { recursive: true });
  const catalogDir = join(root, "stations");
  mkdirSync(catalogDir);
  const config = {
    repository: "owner/site",
    path: stationPath,
    baseBranch: "main",
    env: ["CHROME"],
    testPaths: ["**/*.test.ts"],
    setup: [{ name: "install", argv: ["npm", "ci"], timeoutMs: 1000 }],
    checks: [
      { name: "lint", argv: ["npm", "run", "lint"], timeoutMs: 1000 },
      { name: "unit", argv: ["npm", "test"], timeoutMs: 1000, cases: ["node", "case.mjs"] },
    ],
  };
  writeFileSync(join(catalogDir, "site.md"), `# site\n\nThe portfolio site.\nIn TypeScript.\n\n**Commissioned:** Yes, on 2026-11-26.\n\n\`\`\`json\n${JSON.stringify(config)}\n\`\`\`\n`);
  writeFileSync(join(catalogDir, "draft.md"), "# draft\n\nNot attached yet.\n\n**Commissioned:** No.\n");

  const [draft, site] = stationCatalog(catalogDir);
  assert.deepEqual(site, {
    name: "site",
    description: "The portfolio site. In TypeScript.",
    commissioned: true,
    commissionedOn: "2026-11-26",
    sim: false,
    checks: [
      { name: "lint", argv: ["npm", "run", "lint"], cases: false },
      { name: "unit", argv: ["npm", "test"], cases: true },
    ],
    testPaths: ["**/*.test.ts"],
    env: ["CHROME"],
    setup: ["install"],
    skills: ["deploy", "verify-site"],
  });
  assert.equal(draft?.name, "draft");
  assert.equal(draft?.commissioned, false);
  assert.equal(draft?.commissionedOn, null);
  assert.match(draft?.problem ?? "", /no json block/);
  assert.deepEqual(stationCatalog(join(root, "missing")), []);
});

test("an entry's star system and planet design pass through to the Skyport, and the runner still reads the entry", () => {
  const root = mkdtempSync(join(tmpdir(), "skyport-"));
  const catalogDir = join(root, "stations");
  mkdirSync(catalogDir);
  const skyport = { style: "lava", palette: 2, ring: true, moon: false };
  const config = { repository: "owner/site", path: root, baseBranch: "main", env: [], testPaths: [], setup: [], checks: [], system: " Andromeda ", skyport };
  writeFileSync(join(catalogDir, "site.md"), `# site\n\nThe site.\n\n**Commissioned:** No.\n\n\`\`\`json\n${JSON.stringify(config, null, 2)}\n\`\`\`\n`);
  writeFileSync(join(catalogDir, "loose.md"), `# loose\n\nNo looks.\n\n\`\`\`json\n{ "system": "", "skyport": [1] }\n\`\`\`\n`);

  assert.deepEqual(readStation(catalogDir, "site"), { name: "site", repository: "owner/site", path: root, baseBranch: "main", env: [], testPaths: [], protectedPaths: [], setup: [], checks: [], sim: false });
  const [loose, site] = stationCatalog(catalogDir);
  assert.equal(site?.problem, undefined);
  assert.equal(site?.system, "Andromeda");
  assert.deepEqual(site?.skyport, skyport);
  assert.equal(loose?.system, undefined);
  assert.equal(loose?.skyport, undefined);
  assert.match(loose?.problem ?? "", /repository/);
});

test("Earth's inventory lists the Flight Rules, Principles, Profiles, Procedures and templates by title, and the Crew Roster in order", () => {
  const home = homeInventory(buildGraph(fixtureRepo()));
  assert.deepEqual(home.rules.map((r) => [r.id, r.title, r.path]), [
    ["rule:land-on-go", "Land only on Go", "flight-rules/land-on-go.md"],
    ["rule:no-secrets", "No secrets", "flight-rules/no-secrets.md"],
  ]);
  assert.deepEqual(home.principles.map((p) => p.name), ["principle-misnamed", "principle-prove-it-works"]);
  assert.deepEqual(home.profiles.map((p) => [p.title, p.path]), [["Bug fix", "profiles/bug-fix.md"]]);
  assert.deepEqual(home.procedures.map((p) => p.title), ["Bug-fix procedure"]);
  assert.deepEqual(home.templates.map((t) => t.title), ["Mission Brief", "Pre-launch packet"]);
  assert.deepEqual(home.roster, [
    { role: "capcom", label: "CAPCOM", provider: "google", harness: "antigravity", model: "gemini" },
    { role: "crew", label: "Crew", provider: "anthropic", harness: "claude-code", model: "opus" },
  ]);
});

function flight(): { context: Context; dock: string; records: string } {
  const root = mkdtempSync(join(tmpdir(), "skyport-"));
  const records = join(root, "flight-records", "m-1");
  const dock = join(root, "docks", "site-m-1");
  mkdirSync(records, { recursive: true });
  mkdirSync(join(dock, ".mission"), { recursive: true });
  writeFileSync(join(records, "state.json"), JSON.stringify({ missionId: "m-1", station: "site", dock: { path: dock } }));
  const paths = { log: join(records, "mission.log"), anchor: join(records, "mission.anchor"), lock: join(records, "mission.log.lock") };
  appendEntry(paths, "m-1", "docked", { branch: "mission/m-1", crewHarness: "claude-code" });
  appendEntry(paths, "m-1", "fix", { verdict: "refused", head: "a".repeat(40), reasons: ["lint failed"] });
  const context = {
    flightRecordsRoot: join(root, "flight-records"),
  } as Context;
  return { context, dock, records };
}

test("a mission's detail reads its Mission Log from Flight Records while it flies and once recovered, and tracks packet readiness", () => {
  const { context, dock, records } = flight();
  const planning = missionDetail(context, "m-1");
  assert.equal(planning?.status.stage, "planning");
  assert.equal(planning?.status.needsYou, false);

  writeFileSync(join(dock, ".mission", "pre-launch-packet.md"), "Readback: fix it");
  const docked = missionDetail(context, "m-1");
  assert.equal(docked?.status.stage, "awaiting-approval");
  assert.equal(docked?.status.needsYou, true);
  assert.deepEqual(docked?.log.map((e) => [e.seq, e.kind, e.summary]), [
    [1, "docked", "on mission/m-1 · packed for claude-code"],
    [2, "fix", "refused · lint failed"],
  ]);

  cpSync(join(dock, ".mission"), join(records, "mission"), { recursive: true });
  rmSync(dock, { recursive: true });
  const recovered = missionDetail(context, "m-1");
  assert.equal(recovered?.status.stage, "recovered");
  assert.deepEqual(recovered?.log.map((e) => e.kind), ["docked", "fix"]);
});

test("a mission's detail reports a log that fails its chain, and finds nothing for an unknown or unsafe mission id", () => {
  const { context, records } = flight();
  writeFileSync(join(records, "mission.log"), "");
  const detail = missionDetail(context, "m-1");
  assert.deepEqual(detail?.log, []);
  assert.match(detail?.logProblem ?? "", /anchor records entry 2/);
  assert.equal(missionDetail(context, "m-2"), undefined);
  assert.equal(missionDetail(context, "../m-1"), undefined);
});

test("commissioningStates reads valid JSON records from _commissioning and skips malformed files", () => {
  const root = mkdtempSync(join(tmpdir(), "skyport-comm-"));
  assert.deepEqual(commissioningStates(root), []);
  const dir = join(root, "_commissioning");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "site.json"), JSON.stringify({ station: "site", phase: "hold", detail: "PR #12 ready", prNumber: 12 }));
  writeFileSync(join(dir, "bad.json"), "{broken");
  assert.deepEqual(commissioningStates(root), [{ station: "site", phase: "hold", detail: "PR #12 ready", prNumber: 12 }]);
});
