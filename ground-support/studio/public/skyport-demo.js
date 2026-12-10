import { cards, CHECK, esc, fly, head, sectorsOf, shipIcon } from "/skyport-core.js";

const STAGE = {
	planning: { label: "Planning", p: 0, owner: "Crew", doing: "The Crew is exploring and writing the Pre-launch Packet" },
	prelaunch: { label: "Pre-launch Hold", p: 0, owner: "Flight Director", doing: "The Pre-launch Packet is waiting for your Go", hold: true },
	reproduce: { label: "Reproduce", p: 0.915, owner: "Crew", doing: "The Crew is proving the bug with a failing test" },
	fix: { label: "Fix", p: 0.93, owner: "Crew", doing: "The Crew is making the failing test pass" },
	review: { label: "Review", p: 0.95, owner: "Reviewer", doing: "The Reviewer is reading the diff with fresh eyes" },
	land: { label: "Land Hold", p: 0.95, owner: "Flight Director", doing: "The pull request is ready for your Go", hold: true },
	landed: { label: "Landed", p: 1, owner: "Runner", doing: "Merged, and recorded in Flight Records" },
};
const FLOWS = {
	"bug-fix": ["planning", "prelaunch", "reproduce", "fix", "review", "land", "landed"],
	"quick-fix": ["planning", "prelaunch", "fix", "review", "land", "landed"],
	pathfinder: ["planning", "prelaunch", "reproduce", "fix", "review", "land", "landed"],
};
const PROFILES = [
	["bug-fix", "Bug fix", "Wrong behavior you can reproduce.", "The Crew proves the bug with a failing test before changing any code. Three charged failures, then Safe Mode."],
	["quick-fix", "Quick fix", "Trivial, low-risk edits.", "Skips Reproduce. Up to 3 files and 40 lines can clear a Hold on mechanical checks alone."],
	["pathfinder", "Pathfinder", "Work no other Profile fits.", "Starts from a predicate test and flies a Flight Plan of numbered Stages, each verified before the next."],
];
const ROSTER = [
	["CAPCOM", "Gemini 4 Neon in Antigravity", "Takes your request, writes the Brief and relays every Hold."],
	["Crew", "Opus 5.5 in Claude Code", "Explores, plans and builds inside the Dock."],
	["Explorer", "Sonnet 5.5 in Claude Code", "Reads the Station for the Crew."],
	["Worker", "GPT-6.2 Astra in Codex", "Takes a bounded slice of a Stage."],
	["Reviewer", "GPT-6.2 Astra in Codex", "Judges the diff. Never the same provider as the Crew."],
];
const RULES = [
	["Never commit secrets", "Secret scan in Verify, plus a pre-push hook"],
	["Never push to a Station's main branch", "Branch protection, with the runner as the only push path"],
	["Never Land without the Flight Director's Go", "Only the runner can merge, and only on command"],
	["Crews write only to the Dock", "Harness permissions"],
	["Verified before Land", "The runner's Land gate"],
];
const PRINCIPLES = ["Attack the premise", "Build the lever", "Fix root causes", "Foundational thinking", "Guard the context window", "Laziness protocol", "Make operations idempotent", "Model the domain", "Prove it works", "Redesign from first principles", "Sequence verifiable units", "Subtract before you add", "Test behavior, not implementation"];
const CATALOG = [
	["caleb-mills-dev", "Homestead", "The personal site at caleb-mills.dev: portfolio, writing and a signed-in guestbook.", ["npm test", "npx tsc --noEmit", "npm run build"], ["feed-dates", "og-images", "rss-encode"], ["#f28bb4", "#7a55e0", "#ffc9da", "round", 1.8]],
	["docs-hub", "Homestead", "Public guides and reference pages, rebuilt on every merge.", ["npm run check:links", "npm run build"], ["broken-anchors"], ["#4cc5a6", "#1f8f9c", "#a4ecd0", "pine", 2]],
	["photo-wall", "Homestead", "A family photo gallery that resizes on upload.", ["npm test", "npm run build"], ["album-order", "lazy-load"], ["#f6d266", "#e2745a", "#fff0b5", "round", 2.1]],
	["recipe-box", "Homestead", "Recipes with a shopping list that adds itself up.", ["npm test"], ["cup-to-gram"], ["#e9634f", "#fff0dc", "#f5a08a", "mushroom", 1.7]],
	["mailroom", "Harbor", "Sends every email the other Stations ask for.", ["go test ./...", "go vet ./..."], ["bounce-loop", "utf8-subject"], ["#f7f2e6", "#3d7fd6", "#e0524a", "pine", 2.2]],
	["invoice-bot", "Harbor", "Writes invoices, chases late ones and files the receipts.", ["npm test", "npx tsc --noEmit"], ["tax-round"], ["#8fd06a", "#2a7d6e", "#d7f0a0", "round", 1.9]],
	["uptime-lamp", "Harbor", "Watches every public address and says when one goes dark.", ["go test ./..."], ["dns-flap", "quiet-hours"], ["#3f5fb5", "#f3c64b", "#9db8ff", "crystal", 2.3]],
	["backup-tender", "Harbor", "Copies the databases somewhere safe each night.", ["pytest -q"], ["retention-off-by-one"], ["#c98a5a", "#54697f", "#efc69a", "cactus", 2]],
	["shortlink", "Harbor", "Short addresses with click counts.", ["npm test"], [], ["#b78cf0", "#f6dcff", "#7d4fd0", "crystal", 2.6]],
	["sim-station", "Proving Grounds", "A practice Station. Missions here rehearse the whole factory and touch nothing real.", ["node --test", "npx eslint ."], ["sim-dry-04", "sim-dry-05"], ["#f4a45a", "#e0703a", "#ffd596", "cactus", 2.2]],
	["sim-checkout", "Proving Grounds", "A pretend shop with bugs planted in it on purpose.", ["node --test"], ["sim-dry-06"], ["#ffd166", "#3aa6a0", "#fff0c2", "mushroom", 1.9]],
	["pixel-press", "Workshop", "Shrinks images without anyone noticing.", ["cargo test"], ["alpha-fringe", "webp-dates"], ["#ff8f6b", "#5a3fa8", "#ffd0a8", "crystal", 2]],
	["tiny-queue", "Workshop", "A job queue in one file, used by six other Stations.", ["node --test", "npx eslint ."], ["drain-exit"], ["#69b7ff", "#2d4fa8", "#c9e6ff", "round", 1.8]],
	["env-doctor", "Workshop", "Reads a project's settings and says what's missing.", ["npm test"], [], ["#f5f5fa", "#e05263", "#ffc5cb", "pine", 2.4]],
	["changelog-gen", "Workshop", "Turns merged pull requests into release notes.", ["npm test"], ["merge-commits"], ["#9fc45f", "#6b4a35", "#d8e7a0", "mushroom", 2.1]],
	["type-foundry", "Workshop", "Builds the fonts the other Stations use.", ["pytest -q", "make specimen"], ["kern-av"], ["#5b5e6b", "#e8e2d4", "#8c8f99", "none", 1.6]],
	["lone-exo", "Arcade", "Attached, but not commissioned. Missions wait until every check passes.", [], [], ["#8fb4f5", "#5677d8", "#e2e6ff", "crystal", 2.4]],
	["moon-golf", "Arcade", "Eighteen holes in one-sixth gravity.", ["npm test", "npm run build"], ["putt-clip"], ["#74c365", "#2f8d57", "#b9e58c", "round", 1.5]],
	["word-ladder", "Arcade", "Change one letter at a time. A new pair each day.", ["npm test"], ["daily-reset", "plural-rule"], ["#f0b64f", "#b2513f", "#ffe1a0", "pine", 2]],
	["tile-smith", "Arcade", "A level editor that exports to everything.", ["cargo test"], ["undo-redo"], ["#49c5c0", "#25507a", "#b4f0e8", "mushroom", 2.5]],
];
const ART = {
	"caleb-mills-dev": { ring: "#fff1f6", moons: 1 }, "docs-hub": { moons: 2 }, "photo-wall": { band: ["#f6d266", "#f08a5d", "#fff0b5"], sat: true }, "recipe-box": { ring: "#ffffff" },
	mailroom: { sat: true, caps: true }, "invoice-bot": { moons: 1 }, "uptime-lamp": { band: ["#3f5fb5", "#6f8fe0", "#f3c64b"], ring: "#c9dcff" }, "backup-tender": { ring: "#d9c6ff" }, shortlink: { moons: 2 },
	"sim-station": { sim: true }, "sim-checkout": { sim: true }, "pixel-press": { sat: true }, "tiny-queue": { caps: true, moons: 3 }, "env-doctor": { caps: true },
	"changelog-gen": { band: ["#9fc45f", "#6e9a4c", "#e8dcc0"], moons: 1 }, "type-foundry": { ring: "#e8e2d4", band: ["#6a6d7c", "#8c8f99", "#d9d4c6"] },
	"lone-exo": {}, "moon-golf": { moons: 1 }, "word-ladder": { sat: true }, "tile-smith": { band: ["#49c5c0", "#25507a", "#b4f0e8"], ring: "#b4f0e8" },
};
const RADII = {"caleb-mills-dev": 2.3, "docs-hub": 1.95, "photo-wall": 1.95, "recipe-box": 1.85, "moon-golf": 1.95, "word-ladder": 1.85, "tile-smith": 1.8, "lone-exo": 2, "mailroom": 1.95, "invoice-bot": 2.05, "uptime-lamp": 1.85, "backup-tender": 1.95, "shortlink": 1.75, "sim-station": 2.1, "sim-checkout": 1.85, "pixel-press": 1.85, "tiny-queue": 2.15, "env-doctor": 1.85, "changelog-gen": 1.9, "type-foundry": 1.9};
const seedStations = () => CATALOG.map(([id, system, about, checks, past, look]) => ({
	id, system, sim: system === "Proving Grounds", about, checks, past: [...past], look, repo: `Rakvadium/${id}`, branch: id === "lone-exo" ? "master" : "main",
	kind: id === "lone-exo" ? "construction" : system === "Proving Grounds" ? "sim" : "live",
	tag: id === "lone-exo" ? "Under construction" : system === "Proving Grounds" ? "Sim" : "Commissioned",
	list: id === "lone-exo" ? [
		{ label: "Catalog entry", note: "stations/lone-exo.md names the repository and path", done: true },
		{ label: "Clone on this machine", note: "Found, with origin pointing at Rakvadium/lone-exo", done: true },
		{ label: "Secret scan before push", note: "No pre-push hook runs gitleaks yet", done: false },
		{ label: "Setup and checks", note: "The Catalog entry lists no checks to run", done: false },
		{ label: "Verify skill", note: "The clone has no verify skill on master", done: false },
		{ label: "Branch protection", note: "master accepts direct pushes", done: false },
	] : null,
}));
const L = (min, who, text) => ({ t: Date.now() - min * 60000, who, text });
const dl = (s) => s.split("\n").filter(Boolean).map((l) => [l[0], l.slice(1)]);
const seedMissions = () => [
	{ id: "sim-wf-01", hue: 0, station: "sim-station", profile: "bug-fix", stage: "prelaunch", title: "Compound durations lose everything after the first unit",
		brief: { done: "parseDuration(\"1h30m\") returns 5400000, and single units still work." },
		packet: {
			readback: "parseDuration stops at the first unit it finds, so \"1h30m\" comes back as one hour. It should add every unit together. Single-unit inputs already work and must keep working.",
			cmd: "node --test test/duration.test.js",
			out: [["pass", "✔ parses seconds (0.4ms)"], ["pass", "✔ parses minutes (0.1ms)"], ["pass", "✔ parses hours (0.1ms)"], ["fail", "✖ adds every unit in a compound duration (1.9ms)"], ["fail", "  AssertionError: Expected values to be strictly equal:"], ["fail", "  3600000 !== 5400000"], ["dim", "  at test/duration.test.js:21:10"], ["dim", "tests 4   pass 3   fail 1"]],
			code: { file: "src/duration.js", start: 3, mark: [4], lines: ["export function parseDuration(text) {", "  const match = /^(\\d+)([smh])/.exec(text);", "  if (!match) return NaN;", "  return Number(match[1]) * UNITS[match[2]];", "}"], note: "One exec, anchored at the start. It can only ever see the first unit." },
			plan: [["Reproduce", "Commit the failing test alone, on top of the base."], ["Fix", "Match every number and unit pair, reject leftover text, and sum the results."], ["Verify", "Run the full test and lint checks at HEAD."]],
			files: [["src/duration.js", "The parser"], ["test/duration.test.js", "The failing test"]],
			decisions: [["Reject \"1h30\" as NaN", "A number with no unit is ambiguous, and the parser already returns NaN for text it can't read."]],
		},
		logs: [L(14, "CAPCOM", "Brief written and Dock opened"), L(13, "Runner", "Preflight passed on base 7c41e0a"), L(11, "Crew", "Read src/duration.js and its 3 tests"), L(9, "Crew", "Reproduced the bug in a scratch run"), L(6, "Crew", "Pre-launch Packet submitted"), L(6, "Runner", "Holding for the Flight Director")],
		next: {
			review: { summary: "The parser now reads every unit and refuses anything left over. The new test fails on the base for the reason the Brief gives, and passes here. Nothing blocks landing.", findings: [["src/duration.js:5", "A repeated unit such as \"1h1h\" is summed. That's reasonable, but no test says so."]] },
			pr: { num: 7, add: 13, del: 3, files: [
				{ path: "src/duration.js", add: 6, del: 3, lines: dl(` export function parseDuration(text) {
-  const match = /^(\\d+)([smh])/.exec(text);
-  if (!match) return NaN;
-  return Number(match[1]) * UNITS[match[2]];
+  if (!/^(\\d+[smh])+$/.test(text)) return NaN;
+  let total = 0;
+  for (const [, n, unit] of text.matchAll(/(\\d+)([smh])/g)) {
+    total += Number(n) * UNITS[unit];
+  }
+  return total;
 }`) },
				{ path: "test/duration.test.js", add: 7, del: 0, lines: dl(`+test("adds every unit in a compound duration", () => {
+  assert.equal(parseDuration("1h30m"), 5400000);
+});
+
+test("rejects a number with no unit", () => {
+  assert.ok(Number.isNaN(parseDuration("1h30")));
+});`) },
			], checks: [["node --test", "5 passed"], ["npx eslint .", "Clean"], ["gitleaks", "No secrets"]] },
		} },
	{ id: "auth-refresh", hue: 2, station: "caleb-mills-dev", profile: "pathfinder", stage: "land", title: "Guestbook visitors get signed out mid-message",
		brief: { done: "Ten parallel requests on an expired token make exactly one refresh call." },
		packet: {
			readback: "When several requests find an expired token together, each one refreshes it. The first wins, and the rest present a token that no longer exists and sign the visitor out. All of them should share one refresh.",
			cmd: "npm test -- session",
			out: [["pass", "✓ returns a fresh token unchanged"], ["fail", "✗ ten parallel requests share one refresh"], ["fail", "  expected 1 refresh call, received 10"], ["dim", "Tests  1 failed | 1 passed"]],
			code: { file: "src/lib/session.ts", start: 18, mark: [20], lines: ["export async function getToken() {", "  if (!isExpired(current)) return current.access;", "  current = await refresh(current.refreshToken);", "  return current.access;", "}"], note: "Every caller that arrives during the await starts another refresh." },
			plan: [["Stage 1", "Keep the refresh in flight as a shared promise."], ["Stage 2", "Clear it when it settles, so a failure can be retried."], ["Fix", "Make the predicate test pass at HEAD."]],
			files: [["src/lib/session.ts", "Token handling"], ["tests/session.test.ts", "The predicate test"]],
			decisions: [["Share a promise, not a lock", "One tab owns the session, so nothing has to coordinate across processes."]],
		},
		logs: [L(126, "CAPCOM", "Brief written and Dock opened"), L(112, "Flight Director", "Go for launch"), L(98, "Runner", "Reproduce accepted: the predicate fails on the base"), L(71, "Runner", "Stage 1 of 2 accepted"), L(52, "Runner", "Stage 2 of 2 accepted"), L(39, "Runner", "Fix accepted at 4be91d2"), L(37, "Runner", "Opened PR #42"), L(22, "Reviewer", "Approved with no blocking findings"), L(22, "Runner", "Holding for the Flight Director")],
		next: {
			review: { summary: "The refresh is now shared, and the shared promise is cleared whether it succeeds or fails. The test fails on the base for the reason the Brief gives. I found nothing that should stop it landing.", findings: [["src/lib/session.ts:31", "The 30-second early-expiry margin is a bare number. A named constant would explain it."], ["tests/session.test.ts:52", "A test for two failures in a row would pin down the retry path."]] },
			pr: { num: 42, add: 38, del: 12, files: [
				{ path: "src/lib/session.ts", add: 24, del: 12, lines: dl(` let current: Session;
-let refreshing = false;
+let pending: Promise<Session> | null = null;
+export let refreshedAt = 0;

 export async function getToken() {
   if (!isExpired(current)) return current.access;
-  if (refreshing) await sleep(50);
-  refreshing = true;
-  try {
-    current = await refresh(current.refreshToken);
-  } finally {
-    refreshing = false;
-  }
-}
-
-function isExpired(session: Session) {
-  return session.expires < Date.now();
+  pending ??= renew().finally(() => {
+    pending = null;
+  });
+  current = await pending;
+  refreshedAt = Date.now();
+  return current.access;
+}
+
+async function renew(): Promise<Session> {
+  const next = await refresh(current.refreshToken);
+  if (!next.access) {
+    throw new SessionError("refresh returned no token");
+  }
+  return next;
+}
+
+export function isExpired(session: Session, now = Date.now()) {
+  return session.expires - 30_000 < now;
+}
+export function resetForTest(session: Session) {
+  current = session;
+  pending = null;
 }`) },
				{ path: "tests/session.test.ts", add: 14, del: 0, lines: dl(`+test("ten parallel requests share one refresh", async () => {
+  const calls = stubRefresh();
+  expireToken();
+  await Promise.all(Array.from({ length: 10 }, getToken));
+  expect(calls.count).toBe(1);
+});
+
+test("a failed refresh can be retried", async () => {
+  const calls = stubRefresh({ failFirst: true });
+  expireToken();
+  await expect(getToken()).rejects.toThrow(SessionError);
+  await expect(getToken()).resolves.toBe("fresh");
+  expect(calls.count).toBe(2);
+});`) },
			], checks: [["npm test", "148 passed"], ["npx tsc --noEmit", "Clean"], ["npm run build", "Built in 11s"], ["gitleaks", "No secrets"]] },
		} },
	{ id: "retry-storm", hue: 3, station: "tiny-queue", profile: "bug-fix", stage: "prelaunch", title: "One bad job can jam the whole queue",
		brief: { done: "Five failures in a row wait 1, 2, 4, 8 and 16 seconds." },
		packet: {
			readback: "A job that fails goes straight back on the queue with no delay. A job that always fails runs thousands of times a minute and starves the rest. Each retry should wait twice as long as the last, up to five minutes.",
			cmd: "node --test test/retry.test.js",
			out: [["pass", "✔ retries a failed job (2.1ms)"], ["fail", "✖ waits twice as long after each failure (4.6ms)"], ["fail", "  Expected: [1000, 2000, 4000, 8000, 16000]"], ["fail", "  Received: [0, 0, 0, 0, 0]"], ["dim", "  at test/retry.test.js:34:10"], ["dim", "tests 2   pass 1   fail 1"]],
			code: { file: "src/queue.js", start: 71, mark: [75], lines: ["try {", "  await job.run();", "} catch (error) {", "  job.attempts += 1;", "  this.push(job);", "}"], note: "The job rejoins the line the moment it fails." },
			plan: [["Reproduce", "Commit the failing test alone, with a fake clock."], ["Fix", "Give each job a time before which it can't run, doubled per attempt."], ["Verify", "Run the tests and lint, plus a 10-second soak with one poisoned job."]],
			files: [["src/queue.js", "The worker loop"], ["test/retry.test.js", "The failing test"]],
			decisions: [["Cap the wait at five minutes", "Past that a person should look, and the log already says so."], ["No random jitter", "One process owns the queue, so retries can't pile up together."]],
		},
		logs: [L(41, "CAPCOM", "Brief written and Dock opened"), L(40, "Runner", "Preflight passed on base e1907dd"), L(33, "Crew", "Measured 4,180 retries in one minute"), L(19, "Crew", "Pre-launch Packet submitted"), L(19, "Runner", "Holding: six Stations depend on this one")],
		next: {
			review: { summary: "Failed jobs now wait their turn, and the poisoned-job soak shows healthy jobs running throughout. The change stays in one file, as the Brief asked. Nothing blocks landing.", findings: [["src/queue.js:77", "The five-minute cap could be an option later. Nothing needs it today."]] },
			pr: { num: 18, add: 6, del: 0, files: [
				{ path: "src/queue.js", add: 2, del: 0, lines: dl(` } catch (error) {
   job.attempts += 1;
+  const wait = Math.min(MAX_WAIT, 1000 * 2 ** (job.attempts - 1));
+  job.notBefore = this.clock.now() + wait;
   this.push(job);
 }`) },
				{ path: "test/retry.test.js", add: 4, del: 0, lines: dl(`+test("waits twice as long after each failure", async () => {
+  const waits = await failTimes(5);
+  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000]);
+});`) },
			], checks: [["node --test", "31 passed"], ["npx eslint .", "Clean"], ["gitleaks", "No secrets"]] },
		} },
	{ id: "nav-404", hue: 1, station: "caleb-mills-dev", profile: "quick-fix", stage: "fix", title: "The Work link in the nav opens a 404",
		brief: { done: "Following Work from any page returns 200." },
		packet: {
			readback: "The nav links to /works, but the page lives at /work. Point the link at the page.",
			cmd: "curl -s -o /dev/null -w '%{http_code}' localhost:3000/works",
			out: [["fail", "404"]],
			code: { file: "src/components/Nav.tsx", start: 11, mark: [12], lines: ["<li><Link href=\"/writing\">Writing</Link></li>", "<li><Link href=\"/works\">Work</Link></li>", "<li><Link href=\"/guestbook\">Guestbook</Link></li>"], note: "One letter too many." },
			plan: [["Fix", "Correct the link and add a test that follows every nav link."], ["Verify", "Run tests, types and build at HEAD."]],
			files: [["src/components/Nav.tsx", "The link"], ["tests/nav.test.ts", "New link test"]],
			decisions: [["No redirect from /works", "Nothing outside the site links to it."]],
		},
		logs: [L(31, "CAPCOM", "Brief written and Dock opened"), L(27, "Runner", "Low risk: Pre-launch Hold cleared on policy"), L(26, "Runner", "Scope locked to 2 files"), L(8, "Crew", "Corrected the link in Nav.tsx"), L(3, "Worker", "Writing the link test"), L(1, "Crew", "Running npm test")],
		next: {
			review: { summary: "One character changed, and a test now follows every link in the nav. Nothing blocks landing.", findings: [] },
			pr: { num: 43, add: 4, del: 1, files: [
				{ path: "src/components/Nav.tsx", add: 1, del: 1, lines: dl(`-<li><Link href={"/works"}>Work</Link></li>
+<li><Link href={"/work"}>Work</Link></li>`) },
				{ path: "tests/nav.test.ts", add: 3, del: 0, lines: dl(`+test.each(navLinks)("%s resolves", async (href) => {
+  expect((await fetch(base + href)).status).toBe(200);
+});`) },
			], checks: [["npm test", "149 passed"], ["npx tsc --noEmit", "Clean"], ["npm run build", "Built in 11s"], ["gitleaks", "No secrets"]] },
		} },
	{ id: "photo-tilt", hue: 4, station: "photo-wall", profile: "bug-fix", stage: "reproduce", title: "Phone photos show up sideways",
		brief: { done: "All eight orientation samples render upright." },
		packet: {
			readback: "Resizing drops the orientation a phone writes into each photo, so portrait shots lie on their side. Turn the pixels before resizing.",
			cmd: "npm test -- orientation",
			out: [["pass", "✓ orientation 1"], ["fail", "✗ orientation 6: expected 600x800, received 800x600"], ["fail", "✗ orientation 8: expected 600x800, received 800x600"], ["dim", "Tests  7 failed | 1 passed"]],
			code: { file: "src/resize.ts", start: 22, mark: [23], lines: ["return sharp(input)", "  .resize(width, height)", "  .webp({ quality: 82 })", "  .toBuffer();"], note: "The orientation is gone once resize runs." },
			plan: [["Reproduce", "Commit eight sample photos and the failing test."], ["Fix", "Rotate before resizing."], ["Verify", "Run tests and build at HEAD."]],
			files: [["src/resize.ts", "The resizer"], ["tests/orientation.test.ts", "The failing test"]],
			decisions: [["Fix new uploads only", "Repairing old photos is a separate Mission."]],
		},
		logs: [L(58, "CAPCOM", "Brief written and Dock opened"), L(44, "Flight Director", "Go for launch"), L(12, "Crew", "Collected eight orientation samples"), L(2, "Crew", "Test fails on the base, as expected")],
		next: {
			review: { summary: "All eight orientations render upright, and upright photos pass through unchanged. Nothing blocks landing.", findings: [] },
			pr: { num: 29, add: 5, del: 0, files: [
				{ path: "src/resize.ts", add: 1, del: 0, lines: dl(` return sharp(input)
+  .rotate()
   .resize(width, height)
   .webp({ quality: 82 })`) },
				{ path: "tests/orientation.test.ts", add: 4, del: 0, lines: dl(`+test.each([1, 2, 3, 4, 5, 6, 7, 8])("orientation %i", async (n) => {
+  const { width, height } = await resizeSample(n);
+  expect([width, height]).toEqual([600, 800]);
+});`) },
			], checks: [["npm test", "64 passed"], ["npm run build", "Built in 8s"], ["gitleaks", "No secrets"]] },
		} },
	{ id: "euro-sign", hue: 5, station: "invoice-bot", profile: "quick-fix", stage: "review", title: "Reminder emails show dollars on euro invoices",
		brief: { done: "A euro invoice produces a reminder in euros." },
		packet: {
			readback: "The reminder template has a dollar sign typed into it. Use the invoice's currency instead.",
			cmd: "npm test -- reminder",
			out: [["fail", "✗ uses the invoice currency"], ["fail", "  expected \"€240.00\", received \"$240.00\""]],
			code: { file: "src/reminder.ts", start: 40, mark: [40], lines: ["const due = `$${invoice.total.toFixed(2)}`;"], note: "The dollar sign is fixed in the string." },
			plan: [["Fix", "Format the total with the invoice's currency."], ["Verify", "Run tests and types at HEAD."]],
			files: [["src/reminder.ts", "The template"], ["test/reminder.test.ts", "The failing test"]],
			decisions: [],
		},
		logs: [L(66, "CAPCOM", "Brief written and Dock opened"), L(60, "Runner", "Low risk: Pre-launch Hold cleared on policy"), L(17, "Runner", "Fix accepted at a08e5b3"), L(16, "Runner", "Opened PR #51"), L(4, "Reviewer", "Reading the diff")],
		next: {
			review: { summary: "Reminders now take the currency from the invoice, and a test covers euros. Nothing blocks landing.", findings: [] },
			pr: { num: 51, add: 7, del: 1, files: [
				{ path: "src/reminder.ts", add: 4, del: 1, lines: dl("-const due = `$${invoice.total.toFixed(2)}`;\n+const due = new Intl.NumberFormat(invoice.locale, {\n+  style: \"currency\",\n+  currency: invoice.currency,\n+}).format(invoice.total);") },
				{ path: "test/reminder.test.ts", add: 3, del: 0, lines: dl(`+test("uses the invoice currency", () => {
+  expect(reminder(euroInvoice)).toContain("€240.00");
+});`) },
			], checks: [["npm test", "87 passed"], ["npx tsc --noEmit", "Clean"], ["gitleaks", "No secrets"]] },
		} },
	{ id: "link-rot", hue: 6, station: "docs-hub", profile: "quick-fix", stage: "landed", title: "The install guide links to a deleted page",
		brief: { done: "The link check passes." },
		packet: {
			readback: "The install guide still links to the old quickstart. Point it at the new one.",
			cmd: "npm run check:links",
			out: [["fail", "✗ content/install.md:9  /quickstart  404"]],
			code: null,
			plan: [["Fix", "Change the address."], ["Verify", "Run the link check and build at HEAD."]],
			files: [["content/install.md", "The guide"]],
			decisions: [],
		},
		logs: [L(190, "CAPCOM", "Brief written and Dock opened"), L(171, "Reviewer", "Approved with no findings"), L(168, "Flight Director", "Go to Land"), L(167, "Runner", "Merged and recorded")],
		next: {
			review: { summary: "One address changed, and the link check passes. Nothing blocks landing.", findings: [] },
			pr: { num: 15, add: 1, del: 1, files: [{ path: "content/install.md", add: 1, del: 1, lines: dl(`-Start with the [quickstart](/quickstart).
+Start with the [quickstart](/start).`) }], checks: [["npm run check:links", "212 links"], ["npm run build", "Built in 6s"], ["gitleaks", "No secrets"]] },
		} },
];
const ASKS = [
	["caleb-mills-dev", "bug-fix", "Posts published after 6pm show tomorrow's date in the feed."],
	["word-ladder", "quick-fix", "The share button copies yesterday's score."],
	["sim-station", "pathfinder", "The duration parser accepts days and weeks."],
];
let stations, missions, sel = null, made = 0, shell = null, timer = 0;
const M = (id) => missions.find((m) => m.id === id);
const St = (id) => stations.find((s) => s.id === id);
const isHold = (m) => m.hold && !m.flight;
const holds = () => missions.filter(isHold);
const missionsAt = (id) => missions.filter((m) => m.station === id);
const stationHolds = (id) => holds().filter((m) => m.station === id);
const inSystem = (name) => stations.filter((s) => s.system === name);
const AUTO = { planning: 7000, reproduce: 12000, fix: 12000, review: 12000 };

const dress = (m) => Object.assign(m, { hold: !!STAGE[m.stage].hold, label: STAGE[m.stage].label, ask: m.stage === "land" ? "Clear to land?" : "Ready to launch?", color: HUES[m.hue % HUES.length] });
function ensure(m) {
	if (["review", "land", "landed"].includes(m.stage)) m.pr ??= m.next.pr;
	if (["land", "landed"].includes(m.stage)) m.review ??= m.next.review;
}
const SAY = {
	prelaunch: ["Crew", "Pre-launch Packet submitted"],
	reproduce: ["Runner", "Scope locked. The Crew is clear to reproduce"],
	fix: ["Runner", "Gate accepted. The Crew is clear to fix"],
	review: ["Runner", "Every check passed. Review requested from Codex"],
	land: ["Reviewer", "Approved with no blocking findings"],
	landed: ["Runner", "Merged and recorded"],
};
function setStage(m, to) {
	const from = m.stage;
	m.stage = to;
	const kind = fly(m, STAGE[to].p, to === "landed");
	dress(m);
	ensure(m);
	if (SAY[to]) m.logs.push({ t: Date.now(), who: SAY[to][0], text: SAY[to][1] });
	if (to === "landed" && !St(m.station).past.includes(m.id)) St(m.station).past.push(m.id);
	emit({ type: "stage", m, from, to, kind });
}
function advance(m) {
	const f = FLOWS[m.profile], i = f.indexOf(m.stage);
	if (i < f.length - 1) setStage(m, f[i + 1]);
}
function go(id) {
	const m = M(id);
	if (!m || !isHold(m)) return;
	m.auto = true;
	m.logs.push({ t: Date.now(), who: "Flight Director", text: m.stage === "prelaunch" ? "Go for launch" : "Go to Land" });
	advance(m);
}
function nogo(id, note) {
	const m = M(id);
	if (!m || !isHold(m)) return;
	m.logs.push({ t: Date.now(), who: "Flight Director", text: "No-Go" + (note ? `: ${note}` : ". Changes requested") });
	m.auto = true;
	m.review = null;
	setStage(m, m.stage === "prelaunch" ? "planning" : "fix");
}
function nextPhase() {
	const m = M(sel) ?? missions.find((x) => x.stage !== "landed" && !x.flight) ?? missions[0];
	if (m.flight) { m.flight.t0 = -1e9; return; }
	sel = m.id;
	if (isHold(m)) go(m.id);
	else if (m.stage === "landed") replay("launch");
	else { m.auto = true; advance(m); }
}
function replay(which) {
	const m = M(sel) ?? M(which === "launch" ? "sim-wf-01" : "auth-refresh");
	m.flight = null;
	m.auto = false;
	m.stage = which === "launch" ? "prelaunch" : "land";
	const past = St(m.station).past, i = past.indexOf(m.id);
	if (i >= 0) past.splice(i, 1);
	Object.assign(m, { p: STAGE[m.stage].p, landed: false });
	dress(m);
	ensure(m);
	sel = m.id;
	emit({ type: "rewind", m });
	setTimeout(() => go(m.id), 60);
}
function launch({ station, profile, text }) {
	made++;
	const skip = ["make", "with", "that", "this", "from", "after", "show", "shows", "every", "accepts", "first", "published", "should"];
	const slug = (text.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !skip.includes(w)).slice(0, 2).join("-") || "mission";
	const id = M(slug) ? `${slug}-${made}` : slug, s = St(station), plain = text.replace(/\.$/, "");
	const check = s.checks[0] ?? "npm test", file = "src/index.ts", test = "tests/index.test.ts";
	const m = { id, hue: 6 + made, station, profile, stage: "planning", title: plain, auto: true, at: performance.now(), born: performance.now(),
		brief: { done: "A named test covers it and passes at HEAD." },
		packet: { readback: `The request: ${plain}. I traced it to one place, and one test can check it.`, cmd: check, out: [["fail", `✖ ${plain}`], ["dim", "fail 1"]], code: null, plan: FLOWS[profile].filter((x) => x === "reproduce" || x === "fix").map((x) => [STAGE[x].label, x === "reproduce" ? "Commit the failing test alone." : "Make the smallest change that passes it."]).concat([["Verify", "Run every Station check at HEAD."]]), files: [[file, "The change"], [test, "The test"]], decisions: [["Smallest change first", "Nothing in the request calls for a redesign."]] },
		next: { review: { summary: "The change does what the Brief asks and stays inside the locked files. Nothing blocks landing.", findings: [] }, pr: { num: 60 + made, add: 4, del: 1, files: [{ path: file, add: 1, del: 1, lines: dl("-  return value;\n+  return corrected(value);") }, { path: test, add: 3, del: 0, lines: dl("+test(\"covers the request\", () => {\n+  expect(read(sample)).toEqual(expected);\n+});") }], checks: [...s.checks.map((c) => [c, "Passed"]), ["gitleaks", "No secrets"]] } },
		logs: [{ t: Date.now(), who: "CAPCOM", text: "Brief written and Dock opened" }, { t: Date.now(), who: "Crew", text: "Exploring the Station, read-only" }] };
	dress(m);
	Object.assign(m, { p: 0, landed: false, flight: null });
	missions.push(m);
	sel = id;
	emit({ type: "launched", m });
}
function upkeep(id) {
	const s = St(id);
	if (!s?.list || s.busy) return;
	s.busy = true;
	emit({ type: "station", s });
	const run = () => {
		if (St(id) !== s) return;
		const item = s.list.find((x) => !x.done);
		item.done = true;
		item.note = "Done by Station Upkeep";
		s.busy = s.list.some((x) => !x.done);
		emit({ type: "station", s });
		if (s.busy) setTimeout(run, 1200);
	};
	setTimeout(run, 1200);
}
function commission(id) {
	const s = St(id);
	if (!s?.list?.every((x) => x.done)) return;
	Object.assign(s, { kind: "live", tag: "Commissioned", list: null, about: "Freshly commissioned and ready for its first Mission.", checks: ["npm test"] });
	emit({ type: "commissioned", s });
}
function seed() {
	stations = seedStations();
	missions = seedMissions();
	missions.forEach((m) => { Object.assign(m, { at: performance.now(), p: STAGE[m.stage].p, landed: m.stage === "landed", flight: null });
		dress(m);
		ensure(m); if (m.stage === "landed") St(m.station).past.push(m.id); });
	sel = null;
}
function tick() {
	const now = performance.now();
	for (const m of [...missions]) if (m.auto && !m.flight && AUTO[m.stage] && now - m.at > AUTO[m.stage]) advance(m);
}
const HUES = ["#f0502f", "#2f6bf0", "#efae12", "#8d4ff0", "#0fa877", "#ea5596", "#17a2b8", "#c4661f", "#5f6bd8"];
const hueOf = (m) => m.color;
const ask = (m) => m.ask;
const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 50 ? "now" : s < 3600 ? `${Math.round(s / 60)}m` : `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`; };
const pairs = (cls, rows, tag = "b") => `<ul class="${cls}">${rows.map(([a, b]) => `<li><${tag}>${esc(a)}</${tag}><span>${esc(b)}</span></li>`).join("")}</ul>`;
const sec = (cls, title, body) => `<section class="${cls}"><h3>${title}</h3>${body}</section>`;
const H = {
	code: (c) => `<figure class="code"><figcaption>${esc(c.file)}</figcaption><pre>${c.lines.map((l, i) => `<span class="cl${c.mark.includes(c.start + i) ? " hit" : ""}"><i>${c.start + i}</i>${esc(l)}</span>`).join("")}</pre><p>${esc(c.note)}</p></figure>`,
	packet: (m) => { const p = m.packet; return `<div class="packet${p.code ? "" : " nocode"}"><p class="lead">${esc(p.readback)}</p><div class="col-a">${sec("p-term", "The bug, happening", `<div class="term"><div class="cmd">$ ${esc(p.cmd)}</div><pre>${p.out.map(([c, t]) => `<span class="${c}">${esc(t)}</span>`).join("\n")}</pre></div>`)}${p.code ? sec("p-code", "Where it goes wrong", H.code(p.code)) : ""}</div><div class="col-b">${sec("p-plan", "Flight Plan", `<ol class="plan">${p.plan.map(([a, b]) => `<li><b>${esc(a)}</b><span>${esc(b)}</span></li>`).join("")}</ol>`)}${sec("p-files", "Files it may change", pairs("files", p.files, "code"))}</div><div class="col-c">${sec("p-done", "Done when", `<p>${esc(m.brief.done)}</p>`)}${p.decisions.length ? sec("p-calls", "Calls the Crew made", pairs("files", p.decisions)) : ""}</div></div>`; },
	review: (m) => `<div class="review"><div class="verdict"><svg viewBox="0 0 62 62" aria-hidden="true"><circle cx="31" cy="31" r="31"/><path d="M18 32l9 9 18-20"/></svg><div><h2>Codex approves</h2><p>${esc(m.review.summary)}</p></div></div><div class="col-a">${sec("r-diff", `PR #${m.pr.num} <em class="plus">+${m.pr.add}</em> <em class="minus">−${m.pr.del}</em> <small>${m.pr.files.length} file${m.pr.files.length > 1 ? "s" : ""}</small>`, m.pr.files.map((f) => `<figure class="code diff"><figcaption>${esc(f.path)}<span><em class="plus">+${f.add}</em> <em class="minus">−${f.del}</em></span></figcaption><pre>${f.lines.map(([t, x]) => `<span class="cl ${t === "+" ? "add" : t === "-" ? "del" : ""}"><i>${t === "-" ? "−" : t}</i>${esc(x) || " "}</span>`).join("")}</pre></figure>`).join(""))}</div><div class="col-b">${sec("r-checks", "Checks", pairs("checks", m.pr.checks, "code"))}${sec("r-done", "Done when", `<p>${esc(m.brief.done)}</p>`)}</div><div class="col-c">${sec("r-find", "Findings, none blocking", m.review.findings.length ? pairs("files", m.review.findings, "code") : "<p>None.</p>")}</div></div>`,
	steps: (m) => { const f = FLOWS[m.profile], i = f.indexOf(m.stage); return `<ol class="steps">${f.map((s, n) => `<li class="${n < i || m.stage === "landed" ? "done" : n === i ? (STAGE[s].hold ? "now hold" : "now") : "todo"}"><b>${STAGE[s].label}</b><span>${n === i ? STAGE[s].doing : STAGE[s].owner}</span></li>`).join("")}</ol>`; },
	log: (m) => `<ul class="log">${[...m.logs].reverse().map((l) => `<li><time>${ago(l.t)}</time><b>${esc(l.who)}</b><span>${esc(l.text)}</span></li>`).join("")}</ul>`,
	missionRow: (m) => `<button class="m-row${isHold(m) ? " hold" : ""}" data-act="mission" data-id="${esc(m.id)}">${shipIcon(hueOf(m))}<b>${esc(m.id)}</b><span>${isHold(m) ? ask(m) : STAGE[m.stage].label}</span></button>`,
	roster: () => `<ul class="triples">${ROSTER.map(([a, b, c]) => `<li><b>${a}</b><em>${b}</em><span>${c}</span></li>`).join("")}</ul>`,
	profiles: () => `<ul class="triples">${PROFILES.map(([, a, b, c]) => `<li><b>${a}</b><em>${b}</em><span>${c}</span></li>`).join("")}</ul>`,
	rules: () => `<ul class="triples">${RULES.map(([a, b]) => `<li><b>${a}</b><span>${b}</span></li>`).join("")}</ul>`,
	principles: () => `<ul class="principles">${PRINCIPLES.map((r) => `<li>${r}</li>`).join("")}</ul>`,
};
const rail = (m) => { const f = FLOWS[m.profile], i = f.indexOf(m.stage); return `<ol class="rail" aria-label="Progress">${f.map((s, n) => `<li class="${n < i || m.stage === "landed" ? "done" : n === i ? (STAGE[s].hold ? "hold" : "now") : ""}" title="${STAGE[s].label}"${n === i ? ` aria-current="step"` : ""}></li>`).join("")}</ol><p class="railtext"><b>${STAGE[m.stage].label}</b> <span>${i + 1} of ${f.length}</span></p>`; };
function stepper(m) {
	const h = holds(), i = h.indexOf(m);
	return i >= 0 && h.length > 1 ? `<span class="step"><button type="button" data-act="hold-step" data-id="-1" aria-label="Previous Hold">‹</button>Hold ${i + 1} of ${h.length}<button type="button" data-act="hold-step" data-id="1" aria-label="Next Hold">›</button></span>` : "";
}
const PART = {
	mission(v) {
		const m = M(v.id), p = m.packet, hold = isHold(m), land = m.stage === "land" || m.stage === "landed";
		const a = head(esc(m.title), `<span class="dot" style="background:${hueOf(m)}"></span><b>${esc(m.id)}</b><button type="button" class="link" data-act="station" data-id="${m.station}">${m.station}</button>`, stepper(m)) +
			(land && m.review ? `<p class="say ok">${CHECK}<b>Codex approves</b></p><p class="txt">${esc(m.review.summary)}</p>` : m.stage === "planning" ? `<p class="txt">${STAGE.planning.doing}.</p>` : m.stage === "prelaunch" ? `<p class="txt">${esc(p.readback)}</p>` : `<p class="txt">${STAGE[m.stage].doing}.</p>${rail(m)}`);
		let b = "";
		if (land && m.pr) {
			const f = m.pr.files[0], ch = f.lines.findIndex(([t]) => t !== " ");
			b = `<button type="button" class="peek" data-act="read" data-id="review"><span class="ph"><b>PR #${m.pr.num}</b><em class="plus">+${m.pr.add}</em><em class="minus">−${m.pr.del}</em><i>Read the diff</i></span><span class="mini">${f.lines.slice(ch, ch + 5).map(([t, x]) => `<span class="${t === "+" ? "add" : t === "-" ? "del" : ""}">${t === "-" ? "−" : t}${esc(x)}</span>`).join("")}</span></button><p class="facts2">${CHECK}<span>All ${m.pr.checks.length} checks passed</span><span>${m.review.findings.length ? `${m.review.findings.length} finding${m.review.findings.length > 1 ? "s" : ""}, none blocking` : "No findings"}</span></p>`;
		} else if (m.stage === "prelaunch") {
			b = `<button type="button" class="peek dark" data-act="read" data-id="packet"><span class="ph"><b>The bug, happening</b><i>Read the packet</i></span><span class="mini">${p.out.filter(([c]) => c === "fail").slice(0, 3).map(([, t]) => `<span class="fail">${esc(t)}</span>`).join("")}</span></button><p class="facts2"><b>Plan</b><span>${p.plan.map(([x]) => x).join(", then ")}</span></p><p class="facts2"><b>Scope</b><span>${p.files.map(([x]) => `<code>${esc(x)}</code>`).join(" ")}</span></p>`;
		} else b = `<ul class="feed">${m.logs.slice(-3).reverse().map((l) => `<li><b>${esc(l.who)}</b><span>${esc(l.text)}</span><time>${ago(l.t)}</time></li>`).join("")}</ul>`;
		const full = `<button type="button" class="btn ghost" data-act="read">${m.stage === "prelaunch" ? "Full packet" : land ? "Full review" : "Details"}</button>`;
		const c = !hold ? full : v.note ? `<input data-note aria-label="What should change" placeholder="What should change?"><button type="button" class="btn no" data-act="nogo" data-id="${esc(m.id)}">${m.stage === "land" ? "Request changes" : "Send back"}</button><button type="button" class="btn ghost" data-act="note">Cancel</button>` : `<button type="button" class="btn go" data-act="go" data-id="${esc(m.id)}">${m.stage === "land" ? "Go to land" : "Go for launch"}</button><button type="button" class="btn no" data-act="note">${m.stage === "land" ? "Request changes" : "Send back"}</button>${full}`;
		return cards(a, b, c);
	},
	station(v) {
		const s = St(v.id), mine = missionsAt(s.id), done = s.list?.filter((x) => x.done).length, y = sectorsOf(stations).find((q) => q.name === s.system);
		const a = head(s.id, `<span class="dot" style="background:${y.color}"></span><b>${y.name}</b><span>${s.tag}</span>`) + `<p class="txt">${esc(s.about)}</p>`;
		const b = s.list ? `<ul class="checklist">${s.list.map((c) => `<li class="${c.done ? "ok" : s.busy && s.list.find((x) => !x.done) === c ? "doing" : "no"}" title="${esc(c.note)}">${esc(c.label)}</li>`).join("")}</ul>` : `${mine.length ? mine.map(H.missionRow).join("") : `<p class="txt">Nothing is flying here.</p>`}<p class="facts2"><b>Checks</b><span>${s.checks.map((c) => `<code>${esc(c)}</code>`).join(" ")}</span></p><p class="facts2"><b>Landed</b><span>${s.past.length ? `${s.past.length} Mission${s.past.length > 1 ? "s" : ""}` : "None yet"}</span></p>`;
		const c = !s.list ? `<button type="button" class="btn primary" data-act="open-launch" data-id="${s.id}">Launch a Mission here</button>` : done === s.list.length ? `<button type="button" class="btn go" data-act="commission" data-id="${s.id}">Commission ${s.id}</button>` : `<button type="button" class="btn primary" data-act="upkeep" data-id="${s.id}" ${s.busy ? "disabled" : ""}>${s.busy ? `Upkeep running, ${done} of ${s.list.length}` : "Start Station Upkeep"}</button>`;
		return cards(a, b, c);
	},
	home() {
		const a = head("Mission Control", "<b>Earth</b>") + `<ul class="feed">${ROSTER.map(([n, e]) => `<li><b>${n}</b><span>${e}</span></li>`).join("")}</ul>`;
		const b = [["roster", "Crew Roster", ROSTER.length], ["profiles", "Profiles", PROFILES.length], ["rules", "Flight Rules", RULES.length], ["principles", "Principles", PRINCIPLES.length]].map(([k, l, n]) => `<button type="button" class="m-row" data-act="read" data-id="${k}"><b>${l}</b><span>${n}</span></button>`).join("");
		return cards(a, b, `<button type="button" class="btn primary" data-act="open-launch">Launch a Mission</button><button type="button" class="btn ghost" data-act="index">All Stations</button>`);
	},
	launch(v) {
		const a = head("Where are we going?", "<b>New Mission</b>") + `<textarea name="text" rows="3" required aria-label="Request" placeholder="What should be true when it lands?"></textarea><button type="button" class="link hint" data-act="ask">Try an example</button>`;
		const b = `<label class="fld"><b>Destination</b><select name="station">${[...new Set(stations.map((s) => s.system))].map((y) => `<optgroup label="${y}">${inSystem(y).map((s) => `<option value="${s.id}" ${s.id === v.id ? "selected" : ""} ${s.list ? "disabled" : ""}>${s.id}${s.list ? " (not commissioned)" : ""}</option>`).join("")}</optgroup>`).join("")}</select></label><p class="hint2">Or tap a planet on the map.</p><fieldset class="seg"><legend>Profile</legend>${PROFILES.map((p, i) => `<label title="${p[2]}"><input type="radio" name="profile" value="${p[0]}" ${i ? "" : "checked"}><span>${p[1]}</span></label>`).join("")}</fieldset>`;
		return `<form data-launch>${cards(a, b, `<button class="btn go" type="submit">Send to CAPCOM</button>`)}</form>`;
	},
};
const HOME_TABS = [["roster", "Crew Roster"], ["profiles", "Profiles"], ["rules", "Flight Rules"], ["principles", "Principles"]];
function readerHTML(view) {
	const m = view.type === "mission" ? M(view.id) : null, tabs = [];
	if (m) {
		if (m.review && ["land", "landed"].includes(m.stage)) tabs.push(["review", "Review Verdict"]);
		if (m.stage !== "planning") tabs.push(["packet", "Pre-launch Packet"]);
		tabs.push(["steps", "Progress"], ["log", "Mission Log"]);
	} else tabs.push(...HOME_TABS);
	if (!tabs.some((t) => t[0] === view.tab)) view.tab = m && !isHold(m) && m.stage !== "landed" ? "steps" : tabs[0][0];
	const foot = m && isHold(m) ? `<div class="sh-foot"><input data-note aria-label="What should change" placeholder="What should change, if anything"><button class="btn no" data-act="nogo" data-id="${esc(m.id)}">${m.stage === "land" ? "Request changes" : "Send back"}</button><button class="btn go" data-act="go" data-id="${esc(m.id)}">${m.stage === "land" ? "Go to land" : "Go for launch"}</button></div>` : "";
	return `<div class="sh-head"><h1 tabindex="-1">${m ? esc(m.title) : "Mission Control"}</h1><button class="btn ghost" data-act="unread">Shrink to card</button></div><div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" aria-selected="${view.tab === k}" data-act="tab" data-id="${k}">${l}</button>`).join("")}</div><div class="sh-body">${H[view.tab](m)}</div>${foot}`;
}
function emit(e) {
	const view = shell.view;
	if (e.type === "stage" && e.m.id === view?.id) {
		view.tab = null;
		view.note = false;
		if (e.from === "prelaunch" || e.from === "land") shell.close();
	}
	if (e.type === "launched" || e.type === "rewind") shell.close();
	if (e.type === "rewind" || e.type === "reset") shell.overview();
	if (e.type === "stage") {
		const n = holds().find((m) => m !== e.m);
		if (e.kind === "launch" || e.kind === "land") shell.toast(e.kind === "launch" ? `${e.m.id} is lifting off` : `${e.m.id} is landing`, n?.id, n && `Next Hold: ${n.id}`);
		else if (STAGE[e.to].hold) { if (shell.view?.id !== e.m.id) shell.toast(`${e.m.id} needs your Go`, e.m.id); }
		else if (e.from === "prelaunch" || e.from === "land") shell.toast("Sent back to the Crew");
	}
	if (e.type === "launched") shell.toast("CAPCOM has it. The Crew is planning", e.m.id, "Show");
	if (e.type === "commissioned") shell.toast(`${e.s.id} is commissioned`);
	shell.changed();
}

let asked = 0;
const noteText = () => document.querySelector(shell.reading ? "#sky-reader [data-note]" : "#sky-sheet [data-note]")?.value.trim();

export function createDemo(sh) {
	shell = sh;
	seed();
	return {
		name: "demo",
		get stations() { return stations; },
		get missions() { return missions; },
		world: (s) => ({ look: s.look, art: ART[s.id] ?? {}, r: RADII[s.id], site: !!s.list, prog: s.list ? (s.list.filter((c) => c.done).length - 2) / 4 : 1, busy: !!s.busy, sim: s.sim, flags: Math.min(3, s.past.filter((id) => !M(id)).length), seed: CATALOG.findIndex(([id]) => id === s.id) }),
		extras: () => [],
		about: (s) => s.about,
		parts: PART,
		reader: readerHTML,
		controls: () => `<button data-act="next">Next phase</button><button data-act="replay-launch">Replay liftoff</button><button data-act="replay-land">Replay landing</button><button data-act="reset">Reset</button>`,
		start() { timer = setInterval(tick, 100); },
		stop() { clearInterval(timer); },
		opened(v) { if (v.type === "mission") sel = v.id; },
		acts: {
			go, next: nextPhase, upkeep, commission,
			nogo: (id) => nogo(id, noteText()),
			note: () => { shell.view.note = !shell.view.note; shell.paint(); document.querySelector("#sky-sheet [data-note]")?.focus(); },
			reset: () => { seed(); emit({ type: "reset" }); shell.close(); shell.toast("The demo is back at the start"); },
			"replay-launch": () => replay("launch"),
			"replay-land": () => replay("land"),
			ask: (_, el) => { const a = ASKS[asked++ % ASKS.length], f = el.closest("form").elements; f.station.value = a[0]; f.profile.value = a[1]; f.text.value = a[2]; shell.view.id = a[0]; },
			"open-launch": (id) => { shell.open({ type: "launch", id: id && !St(id)?.list ? id : "caleb-mills-dev" }); document.querySelector("#sky-sheet textarea").focus({ preventScroll: true }); },
		},
		canLaunchTo: (id) => !St(id).list,
		submit(form) { const text = form.elements.text.value.trim(); if (text) launch({ station: form.elements.station.value, profile: form.elements.profile.value, text }); },
	};
}
