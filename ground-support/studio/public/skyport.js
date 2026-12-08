import { attachStation, checkStation, commissionStation, CONFLICT, createItem, deleteItem, KIND_HINTS, KIND_NAMES, launchCommissioning, launchMission, launchUpkeep, listQuestions, listRepos, messageCapcom, readFile, saveFile, setProposalState, setRocketColor, showThread, showWorkflow, signalWorkflow } from "/items.js";

const W = 1800, H = 1180;
const OUT = "#140f38";
const HUB = { cx: 900, cy: 590, r: 150 };
const PAD_ANGLES = [-118, -62, -146, -34, -174, -6];
const LANE_MODES = ["flight", "review", "beacon", "refused", "safe", "hold"];
const TONE = { go: "var(--go)", hold: "var(--hold)", stop: "var(--stop)", info: "var(--info)" };
const DESIGNS = [
	{ pal: ["#b5fbe4", "#3fc8a8", "#0d4f4c"], style: "continents" },
	{ pal: ["#ffe1b8", "#f39a4a", "#8a3b14"], style: "bands" },
	{ pal: ["#f2f4fa", "#a3abc4", "#4a5272"], style: "craters" },
	{ pal: ["#ffd0b0", "#e2553c", "#5a1020"], style: "lava" },
	{ pal: ["#ffe6f3", "#f28cc0", "#7a2258"], style: "swirl" },
	{ pal: ["#f2fcff", "#8fd0f5", "#24538f"], style: "ice" },
	{ pal: ["#fff8cc", "#f5c842", "#7d5a0c"], style: "bands" },
	{ pal: ["#ddffc8", "#6fd04c", "#1a5e26"], style: "continents" },
	{ pal: ["#fff2d6", "#e0b070", "#6e461c"], style: "dunes" },
];
const STYLES = [...new Set(DESIGNS.map((d) => d.style))];
const TRAINING_MOON = { pal: ["#f1e2ff", "#a77ee8", "#3a2178"], style: "craters" };
const RINGS = ["#ffe9a8", "#d9f0ff"];
const DEFAULT_ROCKET = "#ffd25e";
const SYSTEMS_AFTER = 12;
const LOCAL_SYSTEM = "Local system";
const NEBULAE = ["#7a4fe0", "#3f7fe8", "#d8509e", "#2fb39a", "#e07a3f", "#5a5ae8"];
const TILT = -14;
const ORBIT_SECONDS = 18;
const STAGE_LABEL = {
	planning: "Exploring & planning",
	"awaiting-approval": "Countdown hold · your approval",
	review: "Docked at Review",
	"awaiting-go": "Waiting for your Go",
	hold: "Holding for you",
	"safe-mode": "Safe Mode",
	landed: "Landed",
	recovered: "Recovered",
	unreadable: "Records unreadable",
};

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : /(?:s|x|z|ch|sh)$/.test(word) ? "es" : "s"}`;
const lerpPt = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
function rng(seed) { let s = seed; return () => (s = (s * 16807) % 2147483647) / 2147483647; }
function hash(text) {
	let h = 2166136261;
	for (const c of text) h = Math.imul(h ^ c.codePointAt(0), 16777619);
	return h >>> 0;
}

const data = { stations: [], home: null, statuses: [], launches: [], proposals: [], questions: [], prefs: { rocketColors: [], rockets: {} } };
const view = { filter: "all", focus: null, box: [0, 0, W, H], panel: { kind: "overview" }, detail: null, details: {}, openDocs: {}, edit: null, form: null, confirm: null, note: null, checks: {}, threads: {}, drafts: {}, looks: {}, closedProposals: {}, workflows: {}, holdReasons: {}, signaling: {} };
let STATIONS = [];
let ROCKETS = [];
let SYSTEMS = [];
let WORLD = [0, 0, W, H];
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const stagesOf = (s) => [
	...(s?.gates ?? []).map((g, i, all) => [g.title, all.length > 1 ? 0.25 + (i * 0.25) / (all.length - 1) : 0.45, g.kind]),
	...(s?.review === "none" ? [] : [["Review", 0.72, "review"]]),
	["Your Go", 0.88, "go"],
];
const laneStages = (st) => stagesOf(ROCKETS.find((r) => r.station === st.id && LANE_MODES.includes(r.mode) && !r.orbit)?.status);

function stageLabel(s) {
	const i = s.gates.findIndex((g) => g.kind === s.stage);
	if (i === 0) return `Climbing to ${s.gates[0].title}`;
	if (i > 0) return `Through ${s.gates[i - 1].title} · ${s.gates[i].title} next`;
	if (s.stage === "push") return `${s.gates.at(-1).title} accepted · push next`;
	return STAGE_LABEL[s.stage];
}

function modeOf(s) {
	if (s.stage === "planning" || s.stage === "awaiting-approval") return "pad";
	if (s.stage === "landed") return "landed";
	if (s.stage === "recovered" || s.stage === "unreadable") return s.stage;
	if (s.stage === "awaiting-go") return "beacon";
	if (s.stage === "review") return "review";
	if (s.stage === "hold") return "hold";
	if (s.stage === "safe-mode") return "safe";
	return Object.values(s.pips).includes("refused") ? "refused" : "flight";
}

function progressOf(s, mode) {
	const p = s.pips;
	if (mode === "beacon") return 0.88;
	if (mode === "review") return 0.72;
	const stages = stagesOf(s);
	if (mode === "refused") return stages.find(([, , key]) => p[key] === "refused")[1] - 0.07;
	if (p.review === "passed") return 0.88;
	const done = s.gates.findLastIndex((g) => p[g.kind] === "passed");
	if (done === s.gates.length - 1 && done >= 0) return p.review === "pending" ? 0.6 : 0.72;
	if (done >= 0) return (stages[done][1] + stages[done + 1][1]) / 2;
	return 0.15;
}

function rocketOf(s) {
	const mode = modeOf(s);
	const tone = mode === "safe" || mode === "refused" || mode === "unreadable" ? "stop" : s.needsYou ? "hold" : mode === "landed" ? "go" : "info";
	const orbit = Boolean(data.stations.find((st) => st.name === s.station)?.sim) && LANE_MODES.includes(mode);
	return { id: s.missionId, station: s.station, color: colorOf(s.missionId), mode, tone, orbit, f: progressOf(s, mode), status: s };
}

function lookOf(entry) {
	const h = hash(entry.name), chosen = entry.skyport ?? {};
	return {
		style: STYLES.includes(chosen.style) ? chosen.style : DESIGNS[h % DESIGNS.length].style,
		palette: Number.isInteger(chosen.palette) && DESIGNS[chosen.palette] ? chosen.palette : h % DESIGNS.length,
		ring: typeof chosen.ring === "boolean" ? chosen.ring : (h >>> 8) % 3 === 0,
		moon: typeof chosen.moon === "boolean" ? chosen.moon : (h >>> 16) % 3 === 0,
	};
}

function dressed(entry, look) {
	if (entry.sim) return { pal: TRAINING_MOON.pal, style: TRAINING_MOON.style, ring: null, moon: null };
	const pal = DESIGNS[look.palette].pal;
	return { pal, style: look.style, ring: look.ring ? RINGS[(hash(entry.name) >>> 12) % RINGS.length] : null, moon: look.moon ? pal[0] : null };
}

function fitBox(x0, y0, x1, y1) {
	let w = x1 - x0, h = y1 - y0;
	if (w / h > W / H) { const nh = w * H / W; y0 -= (nh - h) / 2; h = nh; } else { const nw = h * W / H; x0 -= (nw - w) / 2; w = nw; }
	return [x0, y0, w, h];
}

function build() {
	ROCKETS = data.statuses.filter((s) => s.stage !== "recovered" && s.stage !== "unreadable" && data.stations.some((st) => st.name === s.station)).map(rocketOf);
	const grouped = data.stations.length > SYSTEMS_AFTER;
	const sized = data.stations.map((entry) => {
		const active = ROCKETS.filter((rk) => rk.station === entry.name && rk.mode !== "landed").length;
		const landed = data.statuses.filter((s) => s.station === entry.name && s.landed).length;
		return { ...entry, ...dressed(entry, view.looks[entry.name]?.look ?? lookOf(entry)), id: entry.name, landed, r: ((entry.sim ? 56 : 70) + Math.min(36, active * 12 + landed * 2)) * (grouped ? 0.72 : 1) };
	});
	STATIONS = grouped ? systemLayout(sized) : ringLayout(sized);
	const before = WORLD.join();
	WORLD = grouped ? fitBox(
		Math.min(0, ...SYSTEMS.map((s) => s.x - s.r)) - 60, Math.min(0, ...SYSTEMS.map((s) => s.y - s.r - 70)) - 40,
		Math.max(W, ...SYSTEMS.map((s) => s.x + s.r)) + 60, Math.max(H, ...SYSTEMS.map((s) => s.y + s.r + 50)) + 40,
	) : [0, 0, W, H];
	if (WORLD.join() !== before && !view.focus) view.box = WORLD.slice();
}

function ringLayout(sized) {
	SYSTEMS = [];
	const n = sized.length;
	return sized.map((st, i) => {
		const a = (i * 2 * Math.PI) / n;
		const d = n > 7 ? (i % 2 ? 400 : 470) : 440;
		return { ...st, x: HUB.cx + Math.cos(a) * d * 1.32, y: Math.min(H - st.r - 60, Math.max(st.r + 70, HUB.cy + Math.sin(a) * d * 0.98)) };
	});
}

const systemOf = (entry) => entry.system ?? LOCAL_SYSTEM;

function systemLayout(sized) {
	const names = [...new Set(sized.map(systemOf))].sort((a, b) => (a === LOCAL_SYSTEM) - (b === LOCAL_SYSTEM) || a.localeCompare(b));
	const groups = names.map((name) => sized.filter((st) => systemOf(st) === name));
	const spreads = groups.map((g) => Math.max(120, (g.length * 170) / (2 * Math.PI)));
	const widest = Math.max(...spreads) + 110, n = groups.length;
	const d = Math.max(HUB.r + widest + 140, n > 1 ? (widest * 2 + 120) / (2 * Math.sin(Math.PI / n)) : 0);
	SYSTEMS = groups.map((g, j) => {
		const a = ((j + 0.5) * 2 * Math.PI) / n - Math.PI / 2;
		return { name: names[j], x: HUB.cx + Math.cos(a) * d * 1.32, y: HUB.cy + Math.sin(a) * d, r: spreads[j] + 110, spread: spreads[j], tint: NEBULAE[hash(names[j]) % NEBULAE.length], count: g.length };
	});
	return groups.flatMap((g, j) => {
		const sys = SYSTEMS[j], toHub = Math.atan2(HUB.cy - sys.y, HUB.cx - sys.x);
		return g.map((st, i) => {
			const a = toHub + Math.PI / g.length + (i * 2 * Math.PI) / g.length;
			return { ...st, x: sys.x + Math.cos(a) * sys.spread, y: sys.y + Math.sin(a) * sys.spread, out: { x: Math.cos(a), y: Math.sin(a) } };
		});
	});
}

const byId = (id) => STATIONS.find((s) => s.id === id);

function defs() {
	return `<defs>
		<filter id="blur-xl" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="60"/></filter>
		<filter id="blur-md" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="8"/></filter>
		<filter id="blur-sm" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="3"/></filter>
		<filter id="soft-shadow" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="4" dy="7" stdDeviation="5" flood-color="#05041a" flood-opacity="0.55"/></filter>
		<linearGradient id="sky" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${H}"><stop offset="0" stop-color="#070a24"/><stop offset="0.55" stop-color="#121543"/><stop offset="1" stop-color="#22185a"/></linearGradient>
		<linearGradient id="body-shade" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ffffff" stop-opacity="0.15"/><stop offset="0.22" stop-color="#ffffff" stop-opacity="0.55"/><stop offset="0.42" stop-color="#ffffff" stop-opacity="0"/><stop offset="0.72" stop-color="#000000" stop-opacity="0.05"/><stop offset="1" stop-color="#0c0830" stop-opacity="0.5"/></linearGradient>
		<linearGradient id="fin" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff8a8f"/><stop offset="1" stop-color="#d63a52"/></linearGradient>
		<linearGradient id="metal" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f4f6ff"/><stop offset="0.5" stop-color="#b8bfdc"/><stop offset="1" stop-color="#7a82a8"/></linearGradient>
		<radialGradient id="glass" cx="35%" cy="30%" r="80%"><stop offset="0" stop-color="#e6f8ff"/><stop offset="0.35" stop-color="#6fc3f2"/><stop offset="1" stop-color="#183f86"/></radialGradient>
		<linearGradient id="nozzle" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#9aa1c7"/><stop offset="0.35" stop-color="#d9ddf2"/><stop offset="1" stop-color="#4b5179"/></linearGradient>
		<radialGradient id="flame-outer" cx="50%" cy="10%" r="90%"><stop offset="0" stop-color="#ffb347"/><stop offset="0.6" stop-color="#ff6a3d"/><stop offset="1" stop-color="#ff3d5a" stop-opacity="0"/></radialGradient>
		<radialGradient id="flame-inner" cx="50%" cy="5%" r="90%"><stop offset="0" stop-color="#ffffff"/><stop offset="0.4" stop-color="#fff2a8"/><stop offset="1" stop-color="#ffc24b" stop-opacity="0"/></radialGradient>
		<radialGradient id="planet-home" cx="30%" cy="18%" r="85%"><stop offset="0" stop-color="#9fe0ff"/><stop offset="0.35" stop-color="#4a8fe6"/><stop offset="0.75" stop-color="#2a56b8"/><stop offset="1" stop-color="#18307a"/></radialGradient>
		<radialGradient id="terminator" cx="78%" cy="80%" r="75%"><stop offset="0.35" stop-color="#05031c" stop-opacity="0"/><stop offset="1" stop-color="#05031c" stop-opacity="0.72"/></radialGradient>
		<radialGradient id="atmo-home" cx="50%" cy="50%" r="50%"><stop offset="0.9" stop-color="#8fd2ff" stop-opacity="0"/><stop offset="0.95" stop-color="#8fd2ff" stop-opacity="0.45"/><stop offset="1" stop-color="#8fd2ff" stop-opacity="0"/></radialGradient>
		<radialGradient id="lamp" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#fffbe6"/><stop offset="0.35" stop-color="#ffd25e"/><stop offset="1" stop-color="#ffb000" stop-opacity="0"/></radialGradient>
		<linearGradient id="beam" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd25e" stop-opacity="0.55"/><stop offset="1" stop-color="#ffd25e" stop-opacity="0"/></linearGradient>
		<linearGradient id="building" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#e9edff"/><stop offset="0.5" stop-color="#bcc4ea"/><stop offset="1" stop-color="#7a83b8"/></linearGradient>
		<linearGradient id="panel" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7ab8ff"/><stop offset="1" stop-color="#2f5fc4"/></linearGradient>
		<linearGradient id="route-glow" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#8fd2ff"/><stop offset="1" stop-color="#7ff7d8"/></linearGradient>
		<symbol id="flame" viewBox="-20 0 40 70" overflow="visible">
			<g><animateTransform attributeName="transform" type="scale" dur="0.22s" repeatCount="indefinite" values="1 1;0.92 1.14;1.04 0.94;1 1"/>
				<path d="M-12,0 C-14,20 -5,40 0,62 C5,40 14,20 12,0 Z" fill="url(#flame-outer)"/>
				<path d="M-7,0 C-8,14 -3,28 0,42 C3,28 8,14 7,0 Z" fill="url(#flame-inner)"/>
			</g>
		</symbol>
		<symbol id="rocket" viewBox="-32 -62 64 124" overflow="visible">
			<path d="M-15,6 C-26,12 -31,25 -29,38 L-13,30 Z" fill="url(#fin)" stroke="${OUT}" stroke-width="2.4" stroke-linejoin="round"/>
			<path d="M15,6 C26,12 31,25 29,38 L13,30 Z" fill="url(#fin)" stroke="${OUT}" stroke-width="2.4" stroke-linejoin="round"/>
			<path d="M-11,34 L11,34 L14,44 L-14,44 Z" fill="url(#nozzle)" stroke="${OUT}" stroke-width="2.4" stroke-linejoin="round"/>
			<path d="M0,-56 C17,-42 21,-15 19,9 C18,21 15,30 12,34 L-12,34 C-15,30 -18,21 -19,9 C-21,-15 -17,-42 0,-56 Z" fill="currentColor"/>
			<path d="M0,-56 C17,-42 21,-15 19,9 C18,21 15,30 12,34 L-12,34 C-15,30 -18,21 -19,9 C-21,-15 -17,-42 0,-56 Z" fill="url(#body-shade)"/>
			<path d="M0,-56 C9,-48 14,-39 16,-29 L-16,-29 C-14,-39 -9,-48 0,-56 Z" fill="url(#fin)"/>
			<path d="M0,-56 C9,-48 14,-39 16,-29 L-16,-29 C-14,-39 -9,-48 0,-56 Z" fill="url(#body-shade)" opacity="0.8"/>
			<path d="M-19.2,13 L19.2,13 L18.6,21 L-18.6,21 Z" fill="#2a2d6e"/>
			<path d="M-19.2,13 L19.2,13 L18.6,21 L-18.6,21 Z" fill="url(#body-shade)" opacity="0.6"/>
			<g fill="#cfd5f2">${[-13, -6.5, 0, 6.5, 13].map((x) => `<circle cx="${x}" cy="17" r="1.25"/>`).join("")}</g>
			<path d="M0,-56 C17,-42 21,-15 19,9 C18,21 15,30 12,34 L-12,34 C-15,30 -18,21 -19,9 C-21,-15 -17,-42 0,-56 Z" fill="none" stroke="${OUT}" stroke-width="2.6" stroke-linejoin="round"/>
			<path d="M-16,-29 L16,-29" stroke="${OUT}" stroke-width="2"/>
			<path d="M-11,-44 C-12,-30 -13,-12 -12,6" fill="none" stroke="#ffffff" stroke-opacity="0.65" stroke-width="2.2" stroke-linecap="round"/>
			<circle cx="0" cy="-10" r="10.5" fill="url(#metal)" stroke="${OUT}" stroke-width="2.4"/>
			<circle cx="0" cy="-10" r="7" fill="url(#glass)" stroke="${OUT}" stroke-width="1.6"/>
			<path d="M-4.5,-13.5 A5.5,5.5 0 0 1 1,-16" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/>
			<circle cx="3" cy="-6.5" r="1.1" fill="#ffffff" opacity="0.8"/>
			<path d="M-2.5,16 L2.5,16 L2.5,42 L-2.5,42 Z" fill="url(#fin)" stroke="${OUT}" stroke-width="2" stroke-linejoin="round"/>
		</symbol>
		<symbol id="satellite" viewBox="-80 -50 160 100" overflow="visible">
			<g stroke="${OUT}" stroke-width="2.4" stroke-linejoin="round">
				<rect x="-76" y="-15" width="48" height="30" rx="3" fill="url(#panel)"/>
				<rect x="28" y="-15" width="48" height="30" rx="3" fill="url(#panel)"/>
			</g>
			<g stroke="#bfe0ff" stroke-opacity="0.55" stroke-width="1">
				${[-64, -52, -40, 40, 52, 64].map((x) => `<line x1="${x}" y1="-13" x2="${x}" y2="13"/>`).join("")}
				<line x1="-74" y1="0" x2="-30" y2="0"/><line x1="30" y1="0" x2="74" y2="0"/>
			</g>
			<path d="M-74,-13 L-60,-13" stroke="#fff" stroke-opacity="0.8" stroke-width="2" stroke-linecap="round"/>
			<rect x="-30" y="-3" width="60" height="6" fill="#8f97c4" stroke="${OUT}" stroke-width="2"/>
			<rect x="-17" y="-24" width="34" height="46" rx="9" fill="url(#building)" stroke="${OUT}" stroke-width="2.6"/>
			<rect x="-17" y="2" width="34" height="8" fill="#ffc54d" stroke="${OUT}" stroke-width="2"/>
			<circle cx="0" cy="-9" r="7" fill="url(#glass)" stroke="${OUT}" stroke-width="2"/>
			<path d="M-3,-12 A4,4 0 0 1 1,-14" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>
			<path d="M-8,22 L8,22 L12,36 L-12,36 Z" fill="url(#metal)" stroke="${OUT}" stroke-width="2.2" stroke-linejoin="round"/>
			<path d="M-14,40 Q0,30 14,40" fill="none" stroke="${OUT}" stroke-width="2.4"/>
			<line x1="0" y1="-24" x2="0" y2="-40" stroke="${OUT}" stroke-width="2.4"/>
			<circle cx="0" cy="-42" r="4.5" fill="#ff7d6e" stroke="${OUT}" stroke-width="2"><animate attributeName="fill" values="#ff7d6e;#ffd0c8;#ff7d6e" dur="1.1s" repeatCount="indefinite"/></circle>
		</symbol>
		<symbol id="buoy" viewBox="-30 -60 60 90" overflow="visible">
			<path d="M-26,40 L-8,-6 L8,-6 L26,40 Z" fill="url(#beam)" opacity="0"/>
			<ellipse cx="0" cy="22" rx="20" ry="7" fill="#7a5a12" stroke="${OUT}" stroke-width="2.2"/>
			<path d="M-18,20 L-10,-6 L10,-6 L18,20 Z" fill="#ffc54d" stroke="${OUT}" stroke-width="2.4" stroke-linejoin="round"/>
			<path d="M-14,8 L14,8" stroke="${OUT}" stroke-width="2"/><path d="M-16,14 L16,14" stroke="#e8a31d" stroke-width="3"/>
			<path d="M-12,-2 L-8,-5" stroke="#fff" stroke-opacity="0.8" stroke-width="2.2" stroke-linecap="round"/>
			<rect x="-7" y="-26" width="14" height="20" rx="3" fill="#fff6dc" stroke="${OUT}" stroke-width="2.2"/>
			<path d="M-9,-26 L9,-26 L5,-34 L-5,-34 Z" fill="#e8a31d" stroke="${OUT}" stroke-width="2.2" stroke-linejoin="round"/>
			<circle cx="0" cy="-16" r="16" fill="url(#lamp)" class="glow"/>
		</symbol>
		<symbol id="flag" viewBox="0 -60 40 64" overflow="visible">
			<line x1="0" y1="2" x2="0" y2="-56" stroke="${OUT}" stroke-width="3.5" stroke-linecap="round"/>
			<line x1="0" y1="2" x2="0" y2="-56" stroke="#e7eaf8" stroke-width="1.5" stroke-linecap="round"/>
			<g class="wave"><path d="M2,-56 L34,-48 L2,-38 Z" fill="currentColor" stroke="${OUT}" stroke-width="2.2" stroke-linejoin="round"/><path d="M2,-56 L18,-52" stroke="#fff" stroke-opacity="0.7" stroke-width="2" stroke-linecap="round"/></g>
			<circle cx="0" cy="-58" r="3" fill="#ffc54d" stroke="${OUT}" stroke-width="1.6"/>
		</symbol>
		<symbol id="sparkle" viewBox="-10 -10 20 20" overflow="visible"><path d="M0,-9 C1,-2 2,-1 9,0 C2,1 1,2 0,9 C-1,2 -2,1 -9,0 C-2,-1 -1,-2 0,-9 Z" fill="#fff"/></symbol>
	</defs>`;
}

function background() {
	const r = rng(29);
	let s = `<rect x="${-W}" y="${-H}" width="${W * 3}" height="${H * 3}" fill="url(#sky)"/>
		<g filter="url(#blur-xl)" opacity="0.75">
			<ellipse cx="1100" cy="180" rx="420" ry="170" fill="#5a2fa8"/>
			<ellipse cx="320" cy="260" rx="320" ry="140" fill="#1f4fae"/>
			<ellipse cx="1560" cy="820" rx="330" ry="160" fill="#a8327c" opacity="0.7"/>
			<ellipse cx="760" cy="560" rx="300" ry="110" fill="#2c2390" opacity="0.8"/>
		</g>`;
	for (let i = 0; i < 360; i++) {
		const x = r() * W, y = r() * (H - 160), big = r() > 0.93, rad = big ? 1.6 + r() : 0.35 + r() * 0.9;
		s += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${rad.toFixed(2)}" fill="${r() > 0.85 ? "#cfe4ff" : r() > 0.9 ? "#ffe6c4" : "#ffffff"}" opacity="${(0.35 + r() * 0.65).toFixed(2)}" class="${r() > 0.7 ? "twinkle" : ""}" style="animation-delay:-${(r() * 3).toFixed(2)}s"/>`;
	}
	[[120, 80, 1], [700, 70, 0.8], [1760, 420, 1.1], [1020, 470, 0.7], [1240, 1020, 0.9], [440, 520, 0.6], [1420, 60, 0.75], [60, 620, 0.8]].forEach(([x, y, k], i) => {
		s += `<g transform="translate(${x},${y}) scale(${k})"><g class="sparkle" style="animation-delay:-${i * 0.4}s"><use href="#sparkle" x="-10" y="-10" width="20" height="20"/></g></g>`;
	});
	s += `<g class="shoot"><line x1="1560" y1="70" x2="1640" y2="30" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity="0.9"/><line x1="1640" y1="30" x2="1720" y2="-10" stroke="#fff" stroke-width="1" stroke-linecap="round" opacity="0.4"/></g>`;
	return s;
}

function surface(st) {
	const { x, y, r, pal, style } = st, i = hash(st.id) % 7;
	const k = r / 100;
	if (style === "bands") {
		return [-0.55, -0.2, 0.15, 0.5].map((t, j) => `<path d="M${x - r * 1.2},${y + t * r} q${r * 0.4},${-14 * k} ${r * 0.8},0 t${r * 0.8},0 t${r * 0.8},0" fill="none" stroke="${j % 2 ? pal[0] : pal[2]}" stroke-opacity="${j % 2 ? 0.55 : 0.35}" stroke-width="${(j % 2 ? 14 : 20) * k}"/>`).join("") + `<ellipse cx="${x + r * 0.3}" cy="${y + r * 0.28}" rx="${r * 0.22}" ry="${r * 0.12}" fill="${pal[2]}" opacity="0.55" stroke="${OUT}" stroke-width="1.5"/>`;
	}
	if (style === "craters") {
		return [[-0.35, -0.3, 0.2], [0.3, 0.2, 0.14], [-0.2, 0.42, 0.1], [0.38, -0.32, 0.09], [0.02, 0.05, 0.07]].map(([a, b, c]) => {
			const cx = x + a * r, cy = y + b * r, cr = c * r;
			return `<circle cx="${cx}" cy="${cy}" r="${cr}" fill="${pal[2]}" opacity="0.55" stroke="${OUT}" stroke-opacity="0.5" stroke-width="1.4"/><path d="M${cx - cr * 0.7},${cy - cr * 0.4} A${cr},${cr} 0 0 1 ${cx + cr * 0.3},${cy - cr * 0.85}" fill="none" stroke="#fff" stroke-opacity="0.55" stroke-width="1.5"/>`;
		}).join("");
	}
	if (style === "lava") {
		const cracks = `M${x - r * 0.8},${y - r * 0.1} L${x - r * 0.4},${y - r * 0.25} L${x - r * 0.1},${y + r * 0.05} L${x + r * 0.35},${y - r * 0.1} L${x + r * 0.85},${y + r * 0.2} M${x - r * 0.3},${y + r * 0.5} L${x},${y + r * 0.3} L${x + r * 0.3},${y + r * 0.55} M${x - r * 0.1},${y + r * 0.05} L${x - r * 0.05},${y + r * 0.3}`;
		return `<path d="${cracks}" fill="none" stroke="#ffb347" stroke-width="${7 * k}" stroke-linecap="round" stroke-linejoin="round" filter="url(#blur-sm)"/>
			<path d="${cracks}" fill="none" stroke="#fff1b0" stroke-width="${2.6 * k}" stroke-linecap="round" stroke-linejoin="round" class="glow"/>
			<circle cx="${x + r * 0.38}" cy="${y - r * 0.5}" r="${r * 0.13}" fill="${pal[2]}" stroke="${OUT}" stroke-width="1.5"/><circle cx="${x + r * 0.38}" cy="${y - r * 0.5}" r="${r * 0.05}" fill="#ffb347" class="glow"/>`;
	}
	if (style === "ice") {
		return `<ellipse cx="${x}" cy="${y - r * 0.92}" rx="${r * 0.62}" ry="${r * 0.3}" fill="#ffffff" opacity="0.95"/><ellipse cx="${x}" cy="${y + r * 0.95}" rx="${r * 0.55}" ry="${r * 0.24}" fill="#ffffff" opacity="0.9"/>
			<path d="M${x - r * 0.6},${y} L${x - r * 0.2},${y + r * 0.12} L${x + r * 0.15},${y - r * 0.05} L${x + r * 0.6},${y + r * 0.15} M${x - r * 0.2},${y + r * 0.12} L${x - r * 0.3},${y + r * 0.4}" fill="none" stroke="#e8fbff" stroke-opacity="0.8" stroke-width="${2.4 * k}" stroke-linecap="round"/>`;
	}
	if (style === "swirl") {
		return `<path d="M${x},${y} m${-r * 0.1},0 a${r * 0.1},${r * 0.1} 0 1 1 ${r * 0.2},0 a${r * 0.25},${r * 0.25} 0 1 1 ${-r * 0.5},0 a${r * 0.42},${r * 0.42} 0 1 1 ${r * 0.84},0 a${r * 0.6},${r * 0.6} 0 1 1 ${-r * 1.2},0" fill="none" stroke="#ffffff" stroke-opacity="0.6" stroke-width="${8 * k}" stroke-linecap="round"/>
			${[[-0.5, -0.4], [0.45, 0.35], [-0.3, 0.55], [0.55, -0.3]].map(([a, b]) => `<circle cx="${x + a * r}" cy="${y + b * r}" r="${4 * k}" fill="#fff"/>`).join("")}`;
	}
	if (style === "dunes") {
		return [-0.4, -0.05, 0.3, 0.62].map((t) => `<path d="M${x - r * 1.1},${y + t * r} q${r * 0.3},${-18 * k} ${r * 0.6},0 t${r * 0.6},0 t${r * 0.6},0 t${r * 0.6},0" fill="none" stroke="${pal[2]}" stroke-opacity="0.4" stroke-width="${5 * k}"/>`).join("") + `<g transform="translate(${x + r * 0.15},${y - r * 0.55})"><path d="M-8,10 L0,-6 L8,10 Z" fill="${pal[2]}" opacity="0.6"/></g>`;
	}
	const cloud = (cx, cy) => `<path d="M${cx},${cy} q${10 * k},${-9 * k} ${22 * k},${-1 * k} q${10 * k},${-7 * k} ${20 * k},${1 * k} q${10 * k},${1 * k} ${7 * k},${8 * k} l${-52 * k},0 q${-6 * k},${-6 * k} ${3 * k},${-8 * k} z" fill="#ffffff" opacity="0.9"/>`;
	return `<path d="M${x - r * 0.75},${y - r * 0.15} C${x - r * 0.55},${y - r * 0.55} ${x - r * 0.05},${y - r * 0.45} ${x + r * 0.05},${y - r * 0.15} C${x + r * 0.2},${y + r * 0.2} ${x - r * 0.25},${y + r * 0.45} ${x - r * 0.55},${y + r * 0.3} C${x - r * 0.8},${y + r * 0.2} ${x - r * 0.9},${y + r * 0.05} ${x - r * 0.75},${y - r * 0.15} Z" fill="${pal[0]}" opacity="0.4"/>
		<path d="M${x + r * 0.2},${y + r * 0.3} C${x + r * 0.45},${y + r * 0.1} ${x + r * 0.85},${y + r * 0.3} ${x + r * 0.8},${y + r * 0.6} C${x + r * 0.7},${y + r * 0.85} ${x + r * 0.3},${y + r * 0.8} ${x + r * 0.2},${y + r * 0.3} Z" fill="${pal[0]}" opacity="0.4"/>
		${[0, 1].map((j) => `<g class="drift" style="animation-delay:-${j * 18 + i * 3}s">${cloud(x - r * 0.5 + j * r * 0.9, y - r * 0.4 + j * r * 0.45)}${cloud(x + r * 1.9 + j * r * 0.9, y - r * 0.4 + j * r * 0.45)}</g>`).join("")}`;
}

function planetDefs() {
	return STATIONS.map((st, i) => gradient(i, st.pal)).join("");
}

function systemSvg(sys, j) {
	const r = rng(hash(sys.name) || 1);
	const specks = Array.from({ length: 14 }, () => { const a = r() * Math.PI * 2, d = Math.sqrt(r()) * sys.r * 0.9; return `<circle cx="${(sys.x + Math.cos(a) * d).toFixed(1)}" cy="${(sys.y + Math.sin(a) * d).toFixed(1)}" r="${(0.8 + r() * 1.4).toFixed(2)}" fill="#fff" opacity="${(0.35 + r() * 0.5).toFixed(2)}" class="${r() > 0.5 ? "twinkle" : ""}"/>`; }).join("");
	const label = `${sys.count} Station${sys.count === 1 ? "" : "s"}`, lw = label.length * 6.6 + 20;
	return `<g class="system" data-system="${esc(sys.name)}" role="button" tabindex="0" aria-label="Star system ${esc(sys.name)}">
		<radialGradient id="neb-${j}"><stop offset="0" stop-color="${sys.tint}" stop-opacity="0.42"/><stop offset="0.55" stop-color="${sys.tint}" stop-opacity="0.2"/><stop offset="1" stop-color="${sys.tint}" stop-opacity="0"/></radialGradient>
		<ellipse cx="${sys.x - sys.r * 0.22}" cy="${sys.y + sys.r * 0.12}" rx="${sys.r * 0.7}" ry="${sys.r * 0.46}" fill="${sys.tint}" opacity="0.2" filter="url(#blur-xl)"/>
		<circle cx="${sys.x}" cy="${sys.y}" r="${sys.r}" fill="url(#neb-${j})"/>
		<circle cx="${sys.x}" cy="${sys.y}" r="${sys.r - 14}" fill="none" stroke="#e4dcff" stroke-opacity="0.2" stroke-width="2.4" stroke-dasharray="2 13" stroke-linecap="round"/>
		${specks}
		<g transform="translate(${sys.x},${(sys.y - sys.r - 22).toFixed(1)})">
			<use href="#sparkle" x="${-sys.name.length * 6.4 - 30}" y="-17" width="18" height="18"/>
			<text text-anchor="middle" font-weight="700" font-size="24" letter-spacing="0.5" fill="#f1ecff" stroke="${OUT}" stroke-width="5" paint-order="stroke" class="name">${esc(sys.name)}</text>
			<g transform="translate(${-lw / 2},10)"><rect width="${lw}" height="20" rx="10" fill="#1d2257" stroke="${OUT}" stroke-width="2"/><rect width="${lw}" height="20" rx="10" fill="${sys.tint}" opacity="0.25"/><text x="${lw / 2}" y="14" text-anchor="middle" font-family="Nunito" font-weight="800" font-size="11" fill="#e4dcff">${label}</text></g>
		</g>
	</g>`;
}

function badge(x, y, text, color) {
	const w = text.length * 7.2 + 30;
	return `<g transform="translate(${(x - w / 2).toFixed(1)},${y.toFixed(1)})" filter="url(#soft-shadow)" pointer-events="none">
		<rect width="${w}" height="24" rx="12" fill="${color}" stroke="${OUT}" stroke-width="2.2"/>
		<circle cx="13" cy="12" r="3.6" fill="${OUT}"/>
		<text x="${w / 2 + 6}" y="16.5" text-anchor="middle" font-weight="600" font-size="12.5" fill="${OUT}">${esc(text)}</text>
		<path d="M${w / 2 - 6},24 L${w / 2},31 L${w / 2 + 6},24 Z" fill="${color}" stroke="${OUT}" stroke-width="2.2" stroke-linejoin="round"/>
		<path d="M${w / 2 - 5},23 L${w / 2 + 5},23" stroke="${color}" stroke-width="3"/>
	</g>`;
}

function miniHoop(p, ang, color) {
	const bulbs = Array.from({ length: 8 }, (_, j) => { const t = (j / 8) * Math.PI * 2; return `<circle cx="${(Math.cos(t) * 10).toFixed(1)}" cy="${(Math.sin(t) * 25).toFixed(1)}" r="2.2" fill="#fffbe6" class="chase" style="animation-delay:${(j * 0.15).toFixed(2)}s"/>`; }).join("");
	return `<g transform="translate(${p.x.toFixed(1)},${p.y.toFixed(1)}) rotate(${ang.toFixed(1)})" pointer-events="none"><ellipse rx="10" ry="25" fill="none" stroke="${color}" stroke-width="18" stroke-opacity="0.12" filter="url(#blur-sm)"/><ellipse rx="10" ry="25" fill="none" stroke="${OUT}" stroke-width="9"/><ellipse rx="10" ry="25" fill="none" stroke="${color}" stroke-width="5"/>${bulbs}</g>`;
}

const needsYou = (rk) => rk.status.needsYou;
function stationFlags(st) {
	const here = ROCKETS.filter((r) => r.station === st.id && r.mode !== "landed");
	return { active: here.length > 0, needs: here.some(needsYou), lane: here.some((r) => LANE_MODES.includes(r.mode) && !r.orbit), orbit: here.some((r) => r.orbit) };
}

function orbitOf(st) {
	const rx = st.r * 1.9 + 24, ry = st.r * 0.9 + 22, t = TILT * Math.PI / 180;
	return { rx, ry, reach: Math.hypot(rx * Math.sin(t), ry * Math.cos(t)), path: `M${st.x + rx},${st.y} A${rx},${ry} 0 1 1 ${st.x - rx},${st.y} A${rx},${ry} 0 1 1 ${st.x + rx},${st.y}` };
}

function orbitSvg(st) {
	const o = orbitOf(st);
	return `<g transform="rotate(${TILT} ${st.x} ${st.y})" pointer-events="none">
		<path d="${o.path}" fill="none" stroke="#c9b6ff" stroke-opacity="0.16" stroke-width="16" filter="url(#blur-sm)"/>
		<path d="${o.path}" fill="none" stroke="${OUT}" stroke-opacity="0.8" stroke-width="6.5" stroke-dasharray="8 10" stroke-linecap="round"/>
		<path d="${o.path}" fill="none" stroke="#e4d6ff" stroke-opacity="0.85" stroke-width="2.6" stroke-dasharray="8 10" stroke-linecap="round" class="flow"/>
	</g>`;
}

function planetBody(st, key) {
	const { x, y, r } = st;
	const ring = (half) => {
		if (!st.ring) return "";
		const id = `crg-${half}-${key}`;
		return `<g transform="rotate(-16 ${x} ${y})"><clipPath id="${id}"><rect x="${x - r * 2}" y="${half === "back" ? y - r : y}" width="${r * 4}" height="${r}"/></clipPath><g clip-path="url(#${id})"><ellipse cx="${x}" cy="${y}" rx="${r * 1.55}" ry="${r * 0.28}" fill="none" stroke="${OUT}" stroke-width="${r * 0.12 + 6}"/><ellipse cx="${x}" cy="${y}" rx="${r * 1.55}" ry="${r * 0.28}" fill="none" stroke="${st.ring}" stroke-opacity="0.9" stroke-width="${r * 0.12}"/></g></g>`;
	};
	const moon = st.moon ? `<g>${still() ? "" : `<animateTransform attributeName="transform" type="rotate" from="0 ${x} ${y}" to="360 ${x} ${y}" dur="${16 + (hash(st.id) % 9)}s" repeatCount="indefinite"/>`}<circle cx="${x + r + 30}" cy="${y}" r="${Math.max(8, r * 0.16)}" fill="${st.moon}" stroke="${OUT}" stroke-width="2.2"/></g>` : "";
	return `<g class="body">
		${ring("back")}
		<circle cx="${x}" cy="${y}" r="${r + 14}" fill="${st.pal[1]}" opacity="0.16" filter="url(#blur-md)"/>
		<circle cx="${x}" cy="${y}" r="${r}" fill="url(#pg-${key})"/>
		<clipPath id="cpc-${key}"><circle cx="${x}" cy="${y}" r="${r}"/></clipPath>
		<g clip-path="url(#cpc-${key})">${surface(st)}<circle cx="${x}" cy="${y}" r="${r}" fill="url(#terminator)"/></g>
		<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${OUT}" stroke-width="${r > 80 ? 4.5 : 3.5}"/>
		<path d="M${x - r * 0.72},${y - r * 0.45} A${r * 0.86},${r * 0.86} 0 0 1 ${x - r * 0.25},${y - r * 0.8}" fill="none" stroke="#fff" stroke-opacity="0.55" stroke-width="${Math.max(3, r * 0.04)}" stroke-linecap="round"/>
		${ring("front")}${moon}
	</g>`;
}

const gradient = (key, pal) => `<radialGradient id="pg-${key}" cx="32%" cy="28%" r="80%"><stop offset="0" stop-color="${pal[0]}"/><stop offset="0.45" stop-color="${pal[1]}"/><stop offset="1" stop-color="${pal[2]}"/></radialGradient>`;

function previewSvg(st, look) {
	const p = { ...st, ...dressed(st, look), x: 130, y: 100, r: 60 };
	return `<defs>${gradient("pv", p.pal)}</defs><rect width="260" height="200" fill="url(#sky)"/>${[[30, 30], [220, 40], [60, 170], [236, 160], [140, 18], [18, 110]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.3" fill="#fff" opacity="0.7"/>`).join("")}${planetBody(p, "pv")}`;
}

function geometry(st) {
	const p = { x: st.x, y: st.y }, t = { x: HUB.cx, y: HUB.cy };
	const d = Math.hypot(t.x - p.x, t.y - p.y), ux = (t.x - p.x) / d, uy = (t.y - p.y) / d;
	const E = { x: p.x + ux * (st.r + 20), y: p.y + uy * (st.r + 20) };
	const len = Math.min(235, d - st.r - HUB.r - 40);
	const S = { x: E.x + ux * len, y: E.y + uy * len };
	return { p, E, S, ux, uy, ang: Math.atan2(E.y - S.y, E.x - S.x) * 180 / Math.PI };
}

function hubWorld() {
	const { cx, cy, r } = HUB;
	const padAt = (deg) => { const a = deg * Math.PI / 180; return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r, deg }; };
	const pads = PAD_ANGLES.slice(0, Math.max(2, ROCKETS.filter((rk) => rk.mode === "pad").length)).map(padAt);
	const gantry = (p) => `<g transform="translate(${p.x.toFixed(1)},${p.y.toFixed(1)}) rotate(${p.deg + 90})"><rect x="-34" y="-6" width="68" height="8" rx="3" fill="#8890c4" stroke="${OUT}" stroke-width="2.2"/><rect x="-30" y="-88" width="10" height="82" fill="#d9475e" stroke="${OUT}" stroke-width="2.2"/>${[0, 1, 2, 3].map((j) => `<path d="M-30,${-88 + j * 20} L-20,${-68 + j * 20}" stroke="${OUT}" stroke-width="1.4"/>`).join("")}<circle cx="-25" cy="-93" r="4" fill="#ffc54d" stroke="${OUT}" stroke-width="1.8"/></g>`;
	const cloud = (x, y) => `<path d="M${x},${y} q12,-11 26,-2 q12,-9 24,2 q12,2 8,10 l-62,0 q-7,-7 4,-10 z" fill="#fff" opacity="0.9"/>`;
	return { pads, svg: `<g class="earth" tabindex="0" role="button" aria-label="Mission Control: what is available at home">
		<circle cx="${cx}" cy="${cy}" r="${r + 60}" fill="#5fa8ff" opacity="0.14" filter="url(#blur-md)"/>
		<circle cx="${cx}" cy="${cy}" r="${r + 18}" fill="url(#atmo-home)"/>
		<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#planet-home)"/>
		<clipPath id="clip-hub"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath>
		<g clip-path="url(#clip-hub)">
			<path d="M${cx - 120},${cy - 40} C${cx - 90},${cy - 100} ${cx - 10},${cy - 90} ${cx + 10},${cy - 40} C${cx + 30},${cy + 10} ${cx - 40},${cy + 40} ${cx - 80},${cy + 30} C${cx - 130},${cy + 20} ${cx - 140},${cy - 10} ${cx - 120},${cy - 40} Z" fill="#3fa36a"/>
			<path d="M${cx + 30},${cy + 40} C${cx + 70},${cy + 10} ${cx + 140},${cy + 40} ${cx + 130},${cy + 90} C${cx + 120},${cy + 130} ${cx + 50},${cy + 130} ${cx + 30},${cy + 40} Z" fill="#3fa36a"/>
			<path d="M${cx + 40},${cy - 110} C${cx + 70},${cy - 120} ${cx + 110},${cy - 100} ${cx + 100},${cy - 70} C${cx + 80},${cy - 60} ${cx + 50},${cy - 80} ${cx + 40},${cy - 110} Z" fill="#3fa36a"/>
			${[0, 1].map((j) => `<g class="drift" style="animation-delay:-${j * 19}s">${cloud(cx - 90 + j * 120, cy - 60 + j * 90)}${cloud(cx + 250 + j * 120, cy - 60 + j * 90)}</g>`).join("")}
			<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#terminator)"/>
		</g>
		<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${OUT}" stroke-width="5"/>
		<circle cx="${cx}" cy="${cy}" r="${r + 10}" fill="none" stroke="#8fd2ff" stroke-width="3" class="focus-ring"/>
		<path d="M${cx - r * 0.75},${cy - r * 0.42} A${r * 0.86},${r * 0.86} 0 0 1 ${cx - r * 0.28},${cy - r * 0.8}" fill="none" stroke="#fff" stroke-opacity="0.55" stroke-width="6" stroke-linecap="round"/>
		<g transform="translate(${cx},${cy - r})"><rect x="-12" y="-62" width="24" height="62" rx="3" fill="url(#building)" stroke="${OUT}" stroke-width="2.4"/>${[0, 1, 2].map((j) => `<rect x="-6" y="${-54 + j * 16}" width="12" height="8" rx="1.5" fill="#ffe7a1" class="${j === 1 ? "window" : ""}"/>`).join("")}<path d="M-17,-62 L17,-62 L12,-76 L-12,-76 Z" fill="#3b4da8" stroke="${OUT}" stroke-width="2.4" stroke-linejoin="round"/><line x1="0" y1="-76" x2="0" y2="-94" stroke="${OUT}" stroke-width="2.2"/><circle cx="0" cy="-96" r="4" fill="#ff7d6e" stroke="${OUT}" stroke-width="1.6"><animate attributeName="opacity" values="1;0.25;1" dur="1.6s" repeatCount="indefinite"/></circle></g>
		<g transform="translate(${cx - 70},${cy - r + 22}) rotate(-28)"><rect x="-4" y="-22" width="8" height="22" fill="url(#building)" stroke="${OUT}" stroke-width="2"/><g class="dish"><path d="M-18,-24 Q0,-4 18,-24 Q0,-32 -18,-24 Z" fill="url(#metal)" stroke="${OUT}" stroke-width="2.2"/></g></g>
		${pads.map(gantry).join("")}
		<text x="${cx}" y="${cy + r + 44}" text-anchor="middle" font-weight="700" font-size="28" fill="#eef5ff" stroke="${OUT}" stroke-width="5" paint-order="stroke" class="name">Mission Control</text>
		<text x="${cx}" y="${cy + r + 66}" text-anchor="middle" font-family="Nunito" font-weight="700" font-size="13" fill="#c9d6ff" stroke="${OUT}" stroke-width="3" paint-order="stroke">home · CAPCOM and the runner</text>
	</g>` };
}

function nameTag(st, f, g) {
	const { x, y } = g.p, r = st.r;
	const active = ROCKETS.filter((rk) => rk.station === st.id && rk.mode !== "landed").length;
	const pill = !st.commissioned && !st.sim ? "under construction" : `${st.landed} landed${active ? ` · ${active} active` : ""}`, pw = pill.length * 6.6 + 20;
	const k = f.active ? 1 : 0.84, size = r > 80 ? 21 : 18, w = st.id.length * size * 0.62;
	const out = st.out ?? { x: -g.ux, y: -g.uy };
	const lx0 = x + out.x * (r * k + 22), ly0 = y + out.y * (r * k + 22);
	let lx = lx0;
	let anchor = out.x > 0.62 ? "start" : out.x < -0.62 ? "end" : "middle";
	if ((anchor === "start" && lx + st.id.length * 11 > WORLD[0] + WORLD[2] - 20) || (anchor === "end" && lx - st.id.length * 11 < WORLD[0] + 20)) anchor = "fallback";
	const ly = f.orbit ? y + orbitOf(st).reach + 70 : anchor === "fallback" ? y + r * k + 36 : anchor === "middle" ? (out.y < 0 ? ly0 - 14 : ly0 + 18) : ly0 + 6;
	if (f.orbit) anchor = "fallback";
	if (anchor === "fallback") { anchor = "middle"; lx = x; }
	const left = anchor === "middle" ? lx - Math.max(w, pw) / 2 : anchor === "start" ? lx : lx - Math.max(w, pw);
	return { lx, ly, anchor, size, active, pill, pw, k, box: [left, ly - size, left + Math.max(w, pw), ly + 32] };
}

function stationSvg(st, i) {
	const f = stationFlags(st), g = geometry(st), { x, y } = g.p, r = st.r;
	const { lx, ly, anchor, size, active, pill, pw, k } = nameTag(st, f, g);
	const building = !st.commissioned && !st.sim;
	const lane = f.lane ? laneSvg(g, laneStages(st)) : "";
	return `<g class="station ${f.active ? "active" : "idle"} ${f.needs ? "needs" : ""}" data-station="${esc(st.id)}" tabindex="0" role="button" aria-label="Station ${esc(st.id)}">
		${lane}${f.orbit ? orbitSvg(st) : ""}
		<g transform="translate(${x},${y}) scale(${k}) translate(${-x},${-y})">
			${f.needs ? `<circle cx="${x}" cy="${y}" r="${r + 26}" fill="none" stroke="#ffc54d" stroke-width="5" class="halo"/><circle cx="${x}" cy="${y}" r="${r + 40}" fill="#ffc54d" opacity="0.12" filter="url(#blur-md)"/>` : ""}
			${planetBody(st, i)}
			${building ? construction(st, g) : ""}
		</g>
		<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${anchor}" font-weight="700" font-size="${size}" fill="#f2f0ff" stroke="${OUT}" stroke-width="5" paint-order="stroke" class="name">${esc(st.id)}</text>
		<g class="pill" transform="translate(${(anchor === "middle" ? lx - pw / 2 : anchor === "start" ? lx : lx - pw).toFixed(1)},${(ly + 10).toFixed(1)})"><rect width="${pw}" height="20" rx="10" fill="#1d2257" stroke="${OUT}" stroke-width="2"/><text x="${pw / 2}" y="14" text-anchor="middle" font-family="Nunito" font-weight="800" font-size="11" fill="${active ? "#ffe6a8" : "#c9d0f5"}">${esc(pill)}</text></g>
	</g>`;
}

function construction(st, g) {
	const { x, y, r } = st, k = Math.max(0.9, r / 70), home = Math.atan2(g.uy, g.ux) * 180 / Math.PI;
	const at = (deg) => { const a = deg * Math.PI / 180; return `translate(${(x + Math.cos(a) * r).toFixed(1)},${(y + Math.sin(a) * r).toFixed(1)}) rotate(${deg + 90}) scale(${k.toFixed(2)})`; };
	const crane = `<g transform="${at(home - 70)}">
		<rect x="-4" y="-52" width="8" height="52" fill="#ffc54d" stroke="${OUT}" stroke-width="2.2"/>
		${[0, 1, 2, 3].map((j) => `<path d="M-4,${-52 + j * 13} L4,${-39 + j * 13} M4,${-52 + j * 13} L-4,${-39 + j * 13}" stroke="${OUT}" stroke-width="1.3"/>`).join("")}
		<rect x="-16" y="-58" width="54" height="7" rx="2" fill="#ffc54d" stroke="${OUT}" stroke-width="2.2"/>
		<rect x="-20" y="-56" width="8" height="10" rx="1.5" fill="#8890c4" stroke="${OUT}" stroke-width="2"/>
		<rect x="-7" y="-50" width="12" height="9" rx="2" fill="url(#glass)" stroke="${OUT}" stroke-width="1.8"/>
		<line x1="33" y1="-51" x2="33" y2="-28" stroke="${OUT}" stroke-width="1.6"/>
		<path d="M30,-28 L36,-28 L36,-23 Q36,-18 32,-18" fill="none" stroke="${OUT}" stroke-width="2.2" stroke-linecap="round"/>
		<rect x="-12" y="-4" width="24" height="6" rx="2" fill="#8890c4" stroke="${OUT}" stroke-width="2"/>
	</g>`;
	const cone = `<g transform="${at(home + 70)}">
		<rect x="-12" y="-4" width="24" height="5" rx="2" fill="#ff8a3d" stroke="${OUT}" stroke-width="2"/>
		<path d="M-9,-3 L-3,-26 L3,-26 L9,-3 Z" fill="#ff8a3d" stroke="${OUT}" stroke-width="2.2" stroke-linejoin="round"/>
		<path d="M-6.4,-12 L6.4,-12 L5.2,-17 L-5.2,-17 Z" fill="#fff6dc"/>
	</g>`;
	return `<g class="construction">
		<g class="scaffold"><circle cx="${x}" cy="${y}" r="${r + 13}" fill="none" stroke="${OUT}" stroke-width="8" stroke-dasharray="16 11"/><circle cx="${x}" cy="${y}" r="${r + 13}" fill="none" stroke="#ffc54d" stroke-width="4" stroke-dasharray="16 11"/></g>
		${crane}${cone}
	</g>`;
}

function laneSvg(g, stages) {
	const ticks = stages.map(([, t]) => { const q = lerpPt(g.S, g.E, t); return `<circle cx="${q.x.toFixed(1)}" cy="${q.y.toFixed(1)}" r="4.5" fill="#1d2257" stroke="#dff3ff" stroke-opacity="0.7" stroke-width="2"/>`; }).join("");
	return `<g class="lane" pointer-events="none">
		<line x1="${g.S.x.toFixed(1)}" y1="${g.S.y.toFixed(1)}" x2="${g.E.x.toFixed(1)}" y2="${g.E.y.toFixed(1)}" stroke="url(#route-glow)" stroke-width="14" stroke-opacity="0.13" stroke-linecap="round" filter="url(#blur-sm)"/>
		<line x1="${g.S.x.toFixed(1)}" y1="${g.S.y.toFixed(1)}" x2="${g.E.x.toFixed(1)}" y2="${g.E.y.toFixed(1)}" stroke="#dff3ff" stroke-opacity="0.65" stroke-width="2.6" stroke-dasharray="3 10" stroke-linecap="round" class="flow"/>
		${ticks}
	</g>`;
}

function pipColors(rk) {
	const color = { passed: "#63e6a0", current: "#79c2ff", refused: "#ff7d6e", hold: rk.mode === "safe" ? "#ff5c8a" : "#ffc54d", pending: "#2b3172" };
	return stagesOf(rk.status).map(([, , key]) => color[rk.status.pips[key]]);
}

function pipsSvg(rk) {
	const colors = pipColors(rk), width = colors.length * 11 + 8;
	return `<rect x="${-width / 2}" y="-7" width="${width}" height="14" rx="7" fill="#11143a" stroke="${OUT}" stroke-width="1.6"/>${colors.map((c, j) => `<circle cx="${(j - (colors.length - 1) / 2) * 11}" cy="0" r="3.6" fill="${c}"/>`).join("")}`;
}

function rocketSvg(rk, n, pads) {
	const st = byId(rk.station), g = geometry(st);
	const tone = needsYou(rk) ? "needs" : rk.mode === "landed" ? "landed" : "active";
	const open = `<g class="rocket ${tone}" data-rocket="${esc(rk.id)}" data-station="${esc(rk.station)}" tabindex="0" role="button" aria-label="${esc(rk.id)}">`;
	const wrap = (inner, at, pips) => `${open}${inner}${pips ? `<g transform="translate(${at.x.toFixed(1)},${(at.y + 42).toFixed(1)})" pointer-events="none">${pipsSvg(rk)}</g>` : ""}</g>`;
	const ship = (at, ang, size, opts = {}) => { const w = size, h = size * 1.94; return `<g class="${opts.cls || ""}"><g transform="translate(${at.x.toFixed(1)},${at.y.toFixed(1)}) rotate(${ang.toFixed(1)})">${opts.flame === false ? "" : `<use href="#flame" x="${-w * 0.22}" y="${h * 0.42}" width="${w * 0.44}" height="${h * 0.4}"/>`}<use href="#rocket" x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" style="color:${esc(rk.color)}"/>${opts.extra || ""}<rect x="${-w * 0.8}" y="${-h * 0.6}" width="${w * 1.6}" height="${h * 1.2}" fill="transparent"/></g></g>`; };
	const pulse = (at) => `<circle cx="${at.x}" cy="${at.y}" r="14" fill="#ffc54d" class="pulse" pointer-events="none"/>`;
	if (rk.mode === "pad") {
		const pad = pads[ROCKETS.filter((x) => x.mode === "pad").indexOf(rk) % pads.length];
		const out = { x: HUB.cx + (pad.x - HUB.cx) * 1.28, y: HUB.cy + (pad.y - HUB.cy) * 1.28 };
		const ring = rk.status.needsYou ? `<circle cx="${out.x}" cy="${out.y}" r="16" fill="#ffc54d" class="pulse" pointer-events="none"/>` : "";
		return wrap(`${ring}${ship(out, pad.deg + 90, 40, { flame: false, cls: rk.status.needsYou ? "shake" : "" })}`, out, false);
	}
	if (rk.mode === "landed") {
		const k = ROCKETS.filter((x) => x.station === rk.station && x.mode === "landed").indexOf(rk);
		const a = (-118 + k * 32) * Math.PI / 180, at = { x: g.p.x + Math.cos(a) * (st.r + 18), y: g.p.y + Math.sin(a) * (st.r + 18) };
		return wrap(`${ship(at, a * 180 / Math.PI + 90, 28, { flame: false })}<use href="#flag" x="${(at.x + 10).toFixed(1)}" y="${(at.y - 44).toFixed(1)}" width="28" height="44" style="color:${esc(rk.color)}" pointer-events="none"/>`, at, false);
	}
	const lights = `<g class="blink"><circle cx="-13" cy="-6" r="4.6" fill="#ff5c8a" stroke="${OUT}" stroke-width="1.5"/><circle cx="13" cy="-6" r="4.6" fill="#ff5c8a" stroke="${OUT}" stroke-width="1.5"/></g>`;
	if (rk.orbit) {
		const mates = ROCKETS.filter((x) => x.station === rk.station && x.orbit), k = mates.indexOf(rk), o = orbitOf(st);
		const origin = { x: 0, y: 0 }, waiting = rk.mode === "hold" || rk.mode === "beacon";
		const craft = (waiting ? pulse(origin) : "") + ship(origin, rk.mode === "refused" ? -90 : 90, 34, { flame: !waiting && rk.mode !== "safe", cls: rk.mode === "refused" ? "bob" : "", extra: rk.mode === "safe" ? lights : "" });
		const tag = `<g transform="rotate(${-TILT}) translate(0,40)" pointer-events="none">${pipsSvg(rk)}</g>`;
		let inner;
		if (still()) {
			const a = (k / mates.length) * 2 * Math.PI + Math.PI / 2, px = st.x + o.rx * Math.cos(a), py = st.y + o.ry * Math.sin(a);
			const heading = Math.atan2(o.ry * Math.cos(a), -o.rx * Math.sin(a)) * 180 / Math.PI;
			inner = `<g transform="translate(${px.toFixed(1)},${py.toFixed(1)}) rotate(${heading.toFixed(1)})">${craft}</g><g transform="translate(${px.toFixed(1)},${py.toFixed(1)})">${tag}</g>`;
		} else {
			const motion = (turn) => `<animateMotion dur="${ORBIT_SECONDS}s" begin="${(-(k / mates.length) * ORBIT_SECONDS).toFixed(2)}s" repeatCount="indefinite" path="${o.path}"${turn ? ` rotate="auto"` : ""}/>`;
			inner = `<g>${craft}${motion(true)}</g><g>${tag}${motion(false)}</g>`;
		}
		return `${open}<g transform="rotate(${TILT} ${st.x} ${st.y})">${inner}</g></g>`;
	}
	const at = lerpPt(g.S, g.E, rk.f);
	if (rk.mode === "refused") return wrap(ship(at, g.ang - 90, 40, { cls: "bob" }), at, true);
	if (rk.mode === "safe") return wrap(ship(at, g.ang + 90 + 70, 40, { flame: false, extra: lights }), at, true);
	if (rk.mode === "hold") return wrap(pulse(at) + ship(at, g.ang + 90, 36, { flame: false }), at, true);
	return wrap((rk.mode === "beacon" ? pulse(at) : "") + ship(at, g.ang + 90, rk.mode === "flight" ? 40 : 36, { cls: n % 2 ? "bob" : "bob-slow" }), at, true);
}

function stageLabels(g, stages) {
	const off = { x: -g.uy, y: g.ux }, gap = 0.16 * Math.hypot(g.E.x - g.S.x, g.E.y - g.S.y);
	const along = Math.abs(g.ux) * 76 + Math.abs(g.uy) * 22, across = Math.abs(g.uy) * 76 + Math.abs(g.ux) * 22;
	const stagger = gap < along + 6;
	return stages.map(([, t], j) => {
		const q = lerpPt(g.S, g.E, t), d = 66 + (stagger && j % 2 ? across + 6 : 0);
		return { x: q.x - off.x * d, y: q.y - off.y * d };
	});
}

function detailFor(st) {
	const g = geometry(st), here = ROCKETS.filter((r) => r.station === st.id && r.mode !== "landed");
	let out = "";
	if (stationFlags(st).lane) {
		const stages = laneStages(st), labels = stageLabels(g, stages);
		stages.forEach(([name, t, key], j) => {
			const q = lerpPt(g.S, g.E, t), off = { x: -g.uy, y: g.ux };
			const anyPast = here.some((r) => r.status.pips[key] === "passed");
			const refused = here.some((r) => r.status.pips[key] === "refused" || (r.mode === "safe" && r.status.pips[key] === "hold"));
			if (name === "Review") out += `<g transform="translate(${(q.x + off.x * 100).toFixed(1)},${(q.y + off.y * 100).toFixed(1)})"><g class="bob-slow"><use href="#satellite" x="-56" y="-35" width="112" height="70"/></g></g>`;
			else if (name === "Your Go") out += `<g transform="translate(${(q.x + off.x * 84).toFixed(1)},${(q.y + off.y * 84).toFixed(1)})"><g class="bob"><use href="#buoy" x="-22" y="-44" width="44" height="66"/></g></g>`;
			else out += miniHoop(q, g.ang, refused ? "#ff7d6e" : anyPast ? "#63e6a0" : "#8fa8ff");
			const { x: lx, y: ly } = labels[j];
			out += `<g transform="translate(${lx.toFixed(1)},${ly.toFixed(1)})"><rect x="-38" y="-11" width="76" height="22" rx="7" fill="#1d2257" stroke="${OUT}" stroke-width="2"/><text y="5" text-anchor="middle" font-weight="600" font-size="12" fill="#eef2ff">${name}</text></g>`;
		});
	}
	const flagged = here.filter((rk) => (needsYou(rk) || rk.mode === "refused") && rk.mode !== "pad");
	const aloft = flagged.filter((rk) => rk.orbit);
	flagged.forEach((rk) => {
		const base = lerpPt(g.S, g.E, rk.f);
		const at = rk.orbit ? { x: g.p.x + (aloft.indexOf(rk) - (aloft.length - 1) / 2) * 190, y: g.p.y - orbitOf(st).reach + 20 } : { x: base.x - g.uy * 130, y: base.y + g.ux * 130 + 40 };
		const said = rk.mode === "refused" ? "refused · back to Crew" : rk.mode === "safe" ? "SAFE MODE" : rk.mode === "beacon" ? "your Go" : "your call";
		const text = rk.orbit ? `${rk.id} · ${said}` : said;
		out += badge(at.x, at.y - 84, text, rk.mode === "safe" ? "#ff5c8a" : rk.mode === "refused" ? "var(--stop)" : "var(--hold)");
	});
	return out;
}

function render() {
	const scene = $("#sky-scene");
	if (view.focus && !byId(view.focus)) {
		view.focus = null;
		view.box = WORLD.slice();
	}
	const hub = hubWorld();
	scene.innerHTML = `<button class="zoomout" id="zoomout" hidden>← All Stations</button><div class="zoomctl"><button data-zoom="in" aria-label="Zoom in" title="Zoom in (+)">+</button><button data-zoom="out" aria-label="Zoom out" title="Zoom out (-)">−</button><button data-zoom="reset" title="Reset view (0)">Reset view</button></div><svg viewBox="${view.box.join(" ")}" role="img" aria-label="Mission Control and its Stations">${defs()}<defs>${planetDefs()}</defs><g transform="translate(${WORLD[0]},${WORLD[1]}) scale(${WORLD[2] / W})">${background()}</g><rect id="bg-hit" x="${WORLD[0]}" y="${WORLD[1]}" width="${WORLD[2]}" height="${WORLD[3]}" fill="transparent"/><g id="systems">${SYSTEMS.map(systemSvg).join("")}</g>${hub.svg}<g id="stations">${STATIONS.map(stationSvg).join("")}</g><g id="detail"></g><g id="rockets">${ROCKETS.map((rk, n) => rocketSvg(rk, n, hub.pads)).join("")}</g></svg>`;
	const svg = scene.querySelector("svg");
	const press = (el, go) => {
		el.addEventListener("click", go);
		el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(e); } });
	};
	svg.querySelectorAll(".station").forEach((el) => {
		press(el, () => focusStation(el.dataset.station));
		el.addEventListener("dblclick", (e) => { e.stopPropagation(); focusStation(el.dataset.station, false); });
	});
	svg.querySelectorAll(".system").forEach((el) => press(el, () => focusSystem(el.dataset.system)));
	svg.querySelectorAll(".rocket").forEach((el) => press(el, (e) => { e.stopPropagation(); focusStation(el.dataset.station, false); pickRocket(el.dataset.rocket); }));
	press(svg.querySelector(".earth"), () => { if (view.focus) zoomOut(); showPanel({ kind: "earth" }); });
	svg.querySelector("#bg-hit").addEventListener("click", () => { if (view.focus) unfocus(); });
	$("#zoomout").addEventListener("click", unfocus);
	applyFilter();
	if (view.focus) focusStation(view.focus, false, true);
}

function applyFilter() {
	const svg = $("#sky-scene svg");
	svg.querySelectorAll(".station").forEach((el) => {
		const f = stationFlags(byId(el.dataset.station));
		const hide = (view.filter === "active" && !f.active) || (view.filter === "needs" && !f.needs);
		el.classList.toggle("faded", hide || (view.focus && view.focus !== el.dataset.station));
		el.classList.toggle("focused", view.focus === el.dataset.station);
	});
	svg.querySelectorAll(".rocket").forEach((el) => {
		const rk = ROCKETS.find((r) => r.id === el.dataset.rocket);
		const hide = (view.filter === "active" && rk.mode === "landed") || (view.filter === "needs" && !needsYou(rk));
		el.classList.toggle("faded", hide || (view.focus && view.focus !== rk.station && rk.mode !== "pad"));
	});
	document.querySelectorAll("#skyport [data-filter]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.filter === view.filter)));
}

let boxFrame = 0;
function animateBox(target) {
	cancelAnimationFrame(boxFrame);
	const from = view.box.slice(), start = performance.now(), ms = still() ? 0 : 700;
	const step = (now) => {
		const t = ms ? Math.min(1, (now - start) / ms) : 1, e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
		view.box = from.map((v, j) => v + (target[j] - v) * e);
		$("#sky-scene svg")?.setAttribute("viewBox", view.box.map((v) => v.toFixed(1)).join(" "));
		if (t < 1) boxFrame = requestAnimationFrame(step);
	};
	boxFrame = requestAnimationFrame(step);
}

function focusStation(id, showCard = true, keepBox = false) {
	const st = byId(id), g = geometry(st), f = stationFlags(st), [nx0, ny0, nx1, ny1] = nameTag(st, f, g).box;
	view.focus = id;
	const pts = [{ x: g.p.x - st.r * 1.7, y: g.p.y - st.r - 60 }, { x: g.p.x + st.r * 1.7, y: g.p.y + st.r + 80 }, { x: nx0 + 20, y: ny0 + 40 }, { x: nx1 - 20, y: ny1 - 10 }];
	if (f.orbit) {
		const o = orbitOf(st);
		pts.push({ x: g.p.x - o.rx - 40, y: g.p.y - o.reach - 110 }, { x: g.p.x + o.rx + 40, y: g.p.y + o.reach + 60 });
	} else {
		pts.push(g.S);
		const stages = laneStages(st);
		stages.forEach(([, t]) => { const q = lerpPt(g.S, g.E, t); pts.push({ x: q.x - g.uy * 110, y: q.y + g.ux * 110 }); });
		stageLabels(g, stages).forEach((l) => pts.push({ x: l.x - 45, y: l.y - 16 }, { x: l.x + 45, y: l.y + 16 }));
	}
	const box = fitBox(Math.min(...pts.map((p) => p.x)) - 60, Math.min(...pts.map((p) => p.y)) - 80, Math.max(...pts.map((p) => p.x)) + 60, Math.max(...pts.map((p) => p.y)) + 50);
	$("#detail").innerHTML = detailFor(st);
	$("#zoomout").hidden = false;
	$("#sky-scene svg").classList.add("zoomed");
	applyFilter();
	if (!keepBox) animateBox(box);
	if (showCard) showPanel({ kind: "station", id });
}

function focusSystem(name) {
	const sys = SYSTEMS.find((s) => s.name === name);
	if (view.focus) zoomOut();
	animateBox(fitBox(sys.x - sys.r - 40, sys.y - sys.r - 80, sys.x + sys.r + 40, sys.y + sys.r + 40));
}

const clampWidth = (w) => Math.min(WORLD[2], Math.max(WORLD[2] / 12, w));

function inWorld([x, y, w]) {
	const cw = clampWidth(w), ch = cw * H / W;
	return [Math.min(Math.max(x, WORLD[0] - cw / 2), WORLD[0] + WORLD[2] - cw / 2), Math.min(Math.max(y, WORLD[1] - ch / 2), WORLD[1] + WORLD[3] - ch / 2), cw, ch];
}

function setBox(box) {
	cancelAnimationFrame(boxFrame);
	view.box = inWorld(box);
	$("#sky-scene svg")?.setAttribute("viewBox", view.box.map((v) => v.toFixed(1)).join(" "));
}

function zoomed(k, at = { x: view.box[0] + view.box[2] / 2, y: view.box[1] + view.box[3] / 2 }) {
	const [x, y, w, h] = view.box, s = clampWidth(w * k) / w;
	return [at.x - (at.x - x) * s, at.y - (at.y - y) * s, w * s, h * s];
}

function toWorld(e) {
	const rect = $("#sky-scene svg").getBoundingClientRect(), [x, y, w, h] = view.box;
	return { x: x + ((e.clientX - rect.left) / rect.width) * w, y: y + ((e.clientY - rect.top) / rect.height) * h };
}

function zoomControl(kind) {
	if (!$("#sky-scene svg")) return;
	if (kind === "reset") return zoomOut();
	animateBox(inWorld(zoomed(kind === "in" ? 0.6 : 1 / 0.6)));
}

function wirePanZoom(scene) {
	let drag = null, dragged = false;
	scene.addEventListener("wheel", (e) => {
		if (!scene.querySelector("svg")) return;
		e.preventDefault();
		setBox(zoomed(Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), toWorld(e)));
	}, { passive: false });
	scene.addEventListener("pointerdown", (e) => {
		if (drag || e.button !== 0 || e.target.closest("button")) return;
		dragged = false;
		drag = { id: e.pointerId, x: e.clientX, y: e.clientY, box: view.box.slice() };
	});
	scene.addEventListener("pointermove", (e) => {
		const svg = scene.querySelector("svg");
		if (!drag || e.pointerId !== drag.id || !svg) return;
		const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
		if (!dragged && Math.hypot(dx, dy) < 5) return;
		if (!dragged) {
			dragged = true;
			scene.setPointerCapture(e.pointerId);
			scene.classList.add("panning");
		}
		const k = drag.box[2] / svg.getBoundingClientRect().width;
		setBox([drag.box[0] - dx * k, drag.box[1] - dy * k, drag.box[2], drag.box[3]]);
	});
	const end = (e) => {
		if (drag?.id !== e.pointerId) return;
		drag = null;
		scene.classList.remove("panning");
		setTimeout(() => (dragged = false));
	};
	window.addEventListener("pointerup", end);
	window.addEventListener("pointercancel", end);
	scene.addEventListener("click", (e) => {
		if (dragged) {
			dragged = false;
			e.stopPropagation();
			return;
		}
		const control = e.target.closest("[data-zoom]");
		if (control) zoomControl(control.dataset.zoom);
	}, true);
	scene.addEventListener("dblclick", (e) => {
		if (!scene.querySelector("svg") || e.target.closest(".station, .rocket, .earth, .system, button")) return;
		animateBox(inWorld(zoomed(0.5, toWorld(e))));
	});
}

function zoomOut() {
	view.focus = null;
	$("#detail").innerHTML = "";
	$("#zoomout").hidden = true;
	$("#sky-scene svg").classList.remove("zoomed");
	applyFilter();
	animateBox(WORLD.slice());
}

function unfocus() {
	zoomOut();
	showPanel({ kind: "overview" });
}

const cardEl = () => $("#sky-card");
const statusOf = (id) => data.statuses.find((s) => s.missionId === id);
const colorOf = (id) => (Object.hasOwn(data.prefs.rockets, id) ? data.prefs.rockets[id] : data.prefs.rocketColors[hash(id) % data.prefs.rocketColors.length] ?? DEFAULT_ROCKET);
const toneOf = (s) => rocketOf(s).tone;
const labelOf = (s) => (modeOf(s) === "refused" ? `Turned back at ${stagesOf(s).find(([, , key]) => s.pips[key] === "refused")[0]}` : stageLabel(s));

function shipButton(s) {
	const color = colorOf(s.missionId);
	return `<button class="ship" data-rk="${esc(s.missionId)}" style="color:${esc(color)}"><i style="background:${esc(color)}"></i><span style="color:var(--ink)">${esc(s.missionId)}<small style="color:${TONE[toneOf(s)]}">${esc(labelOf(s))} · ${esc(s.station)}</small></span></button>`;
}

function stationButton(st) {
	const active = ROCKETS.filter((r) => r.station === st.id && r.mode !== "landed").length;
	const state = st.sim ? "Sim Station" : st.commissioned ? "commissioned" : "not commissioned";
	return `<button class="ship" data-st="${esc(st.id)}" style="color:${st.pal[1]}"><i style="background:${st.pal[1]}"></i><span style="color:var(--ink)">${esc(st.id)}<small>${esc(state)} · ${st.landed} landed${active ? ` · ${active} active` : ""}</small></span></button>`;
}

const backButton = `<button class="btn" id="back">All Stations</button>`;
const list = (items, empty) => (items.length ? `<div class="roster">${items.join("")}</div>` : `<p class="hint">${empty}</p>`);
const chips = (items, empty = "none") => (items.length ? `<div class="chips">${items.map((t) => `<code>${esc(t)}</code>`).join("")}</div>` : `<p class="hint">${empty}</p>`);
const when = (at) => new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function overview() {
	const active = ROCKETS.filter((r) => r.mode !== "landed");
	const landed = STATIONS.reduce((a, s) => a + s.landed, 0);
	const stats = [
		["In flight", active.filter((r) => r.mode !== "pad" && r.mode !== "safe").length, "var(--info)"],
		["Need you", active.filter((r) => needsYou(r)).length + data.statuses.filter((s) => s.stage === "unreadable").length, "var(--hold)"],
		["Trouble", active.filter((r) => r.tone === "stop").length, "var(--stop)"],
		["Landed", landed, "var(--go)"],
	];
	const waiting = data.statuses.filter((s) => s.needsYou && (s.stage === "unreadable" || ROCKETS.some((r) => r.id === s.missionId)));
	return `<div class="kicker">Fleet · ${plural(active.length, "rocket")} · ${plural(STATIONS.length, "Station")}</div>
		<h2>${active.length ? "What's flying" : "Nothing is flying"}</h2>
		<div class="stats">${stats.map(([l, n, c]) => `<div class="stat"><b style="color:${c}">${n}</b><span>${l}</span></div>`).join("")}</div>
		${holdsSection(data.questions)}
		${active.length ? `<div class="kicker">Needs you</div>${list(waiting.map(shipButton), "Nothing needs you right now.")}` : `<p>No mission is in flight. ${plural(landed, "mission")} landed across ${plural(STATIONS.length, "Station")}.</p>`}
		${capcomSection()}
		<div class="section-head"><span class="kicker">Stations</span><button class="mini-btn" data-attach>+ Attach a Station</button></div>${list(STATIONS.map(stationButton), "The Station Catalog is empty.")}
		<p class="hint">Tap a planet to fly in, or Mission Control to see what's at home. Scroll or pinch to zoom, drag to pan, and press 0 to see everything again. Pips under each rocket: each gate of its Profile, then Review and Your Go.</p>`;
}

const statusForHold = (q) => data.statuses.find((s) => (s.workflowRunId && q.runId === s.workflowRunId) || q.request.title.includes(s.missionId));

function docAccordion(doc, key, defaultOpen = false) {
	const open = Object.hasOwn(view.openDocs, key) ? view.openDocs[key] : defaultOpen;
	return `<details class="packet" data-open-doc="${esc(key)}"${open ? " open" : ""}><summary>${esc(doc.title)}</summary><pre class="doc-body">${esc(doc.content)}</pre></details>`;
}

function holdItem(q) {
	const key = `${q.runId}:${q.name}`;
	const details = new Map((q.request.choiceDetails ?? []).map((d) => [d.value, d]));
	const choices = (q.request.choices ?? []).map((c) => {
		const raw = typeof c === "string" ? { value: c, label: c } : { value: c.value, label: c.label ?? c.value, requireReason: Boolean(c.requireReason) };
		const detail = details.get(raw.value);
		return { value: raw.value, label: raw.label, requireReason: Boolean(raw.requireReason || detail?.requireReason) };
	});
	const needsReason = choices.some((c) => c.requireReason);
	const busyNow = Boolean(view.signaling[key]);
	const links = (q.request.links ?? []).map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noreferrer">${esc(l.label)}</a>`).join(" · ");
	const mission = statusForHold(q);
	const docs = mission ? (view.details[mission.missionId]?.docs ?? []) : [];
	const order = q.request.kind === "land" ? ["review-verdict", "pre-launch-packet", "brief", "mission-report"] : ["pre-launch-packet", "brief", "review-verdict", "mission-report"];
	const sortedDocs = [...docs].sort((a, b) => (order.indexOf(a.id) + 1 || 99) - (order.indexOf(b.id) + 1 || 99));
	const docsHtml = sortedDocs.length
		? sortedDocs.map((d, i) => docAccordion(d, `hold:${key}:${d.id}`, i === 0)).join("")
		: mission && !view.details[mission.missionId] ? `<small>Loading mission packet…</small>` : "";
	const inspect = mission && view.panel.kind !== "rocket" ? `<button class="mini-btn" data-rk="${esc(mission.missionId)}">Inspect ${esc(mission.missionId)}</button>` : "";
	return `<div class="doc proposal">
		<span>${q.request.kind ? `<span class="mini" style="background:var(--hold)">${esc(q.request.kind)}</span> ` : ""}${esc(q.request.title)}</span>
		<small>run <code>${esc(q.runId.slice(0, 12))}</code> · ${esc(when(q.askedAt))}${links ? ` · ${links}` : ""}</small>
		${docsHtml}
		${needsReason ? `<input class="hold-reason" data-reason="${esc(key)}" value="${esc(view.holdReasons[key] ?? "")}" placeholder="Reason (required for Reject / Request changes)" autocomplete="off">` : ""}
		<span class="acts">${choices.map((c) => `<button class="mini-btn${c.value === "Approve" || c.value === "Go" ? " go" : c.value === "Reject" || c.value === "Abort" ? " danger" : ""}" data-signal-run="${esc(q.runId)}" data-signal-wait="${esc(q.name)}" data-signal-choice="${esc(c.value)}" data-signal-reason="${c.requireReason ? "1" : ""}"${busyNow ? " disabled" : ""}>${esc(c.label)}</button>`).join("")}${inspect}</span>
	</div>`;
}

function holdsSection(questions) {
	if (!questions.length) return "";
	return `<div class="section-head"><span class="kicker">Workflow Holds · ${questions.length}</span><button class="mini-btn" data-refresh-holds>Refresh</button></div>${list(questions.map(holdItem), "")}`;
}

const docked = (launch) => Boolean(launch.missionId) && data.statuses.some((s) => s.missionId === launch.missionId);

function threadBox(launch) {
	const t = view.threads[launch.threadId] ?? {};
	const shown = !t.view ? ""
		: t.view.text !== undefined ? `<p class="said">${esc(t.view.text)}</p>`
		: `<small>${esc(t.view.status ?? "unknown")}${t.view.title ? ` · ${esc(t.view.title)}` : ""}</small>${t.view.latest ? `<p class="said"><b>${esc(t.view.latest.role)}:</b> ${esc(t.view.latest.text)}</p>` : `<small>No messages yet.</small>`}`;
	return `${shown}${t.error ? `<p class="problem">${esc(t.error)}</p>` : ""}${t.sent ? `<p class="note go">${esc(t.sent)}</p>` : ""}
		<form class="msg" data-msg="${esc(launch.threadId)}"><input name="text" value="${esc(view.drafts[launch.threadId] ?? "")}" placeholder="Message CAPCOM, e.g. Flight Director: approved" aria-label="Message CAPCOM" autocomplete="off"><button class="mini-btn"${t.sending ? " disabled" : ""}>Send</button></form>
		<span class="acts"><button class="mini-btn" data-refresh="${esc(launch.threadId)}"${t.loading ? " disabled" : ""}>${t.loading ? "Refreshing…" : "Refresh"}</button></span>`;
}

function capcomSection() {
	const items = data.launches.slice(0, 5).map((launch) => `<div class="doc launch"><span>${esc(launch.title)} <span class="mini" style="background:${docked(launch) ? "var(--go)" : "var(--hold)"}">${docked(launch) ? "docked" : "launching"}</span></span><small>${esc(launch.station)} · ${esc(when(launch.at))} · thread <code>${esc(launch.threadId)}</code></small>${threadBox(launch)}</div>`);
	return `<div class="section-head"><span class="kicker">CAPCOM · ${plural(data.launches.length, "launch")}</span><button class="mini-btn go" data-launch>Launch a mission</button></div>${list(items, "No mission launched from here yet. Launch one to hand CAPCOM a request.")}`;
}

function launchCard() {
	const capcom = data.home?.roster.find((r) => r.role === "capcom");
	const ready = data.stations.filter((st) => st.commissioned);
	const profiles = data.home?.profiles ?? [];
	const holdOptions = [
		["", "Profile default"],
		["always", "Always ask"],
		["auto-if-low-risk", "Auto if low risk"],
		["never", "Never (full auto)"],
	].map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
	return `<div class="kicker">New · Mission</div><h2>Launch a mission</h2>
		<p class="hint">Starts CAPCOM in a new T3 thread${capcom ? ` (${esc(capcom.harness)} · ${esc(capcom.model)})` : ""} in Mission Control, which drafts the Brief and launches the durable T3 mission workflow.</p>
		<form id="launch-form" class="new-form">
			<label>Station<select name="station" required>${ready.map((st) => `<option value="${esc(st.name)}">${esc(st.name)}${st.sim ? " (Sim Station)" : ""}</option>`).join("")}</select></label>
			<label>Profile<select name="profile"><option value="">Auto (CAPCOM chooses)</option>${profiles.map((p) => `<option value="${esc(p.name)}">${esc(p.title)} (${esc(p.name)})</option>`).join("")}</select></label>
			<label>Pre-launch hold<select name="preLaunch">${holdOptions}</select></label>
			<label>Land hold<select name="land">${holdOptions}</select></label>
			<label>Request<textarea name="request" rows="5" required placeholder="Bug on caleb-mills-dev: the Blog link in the nav 404s on mobile."></textarea></label>
			<label>Mission id (optional)<input name="missionId" pattern="[a-z0-9][a-z0-9\\-]{0,39}" placeholder="fix-nav-404" autocomplete="off"></label>
			${ready.length ? "" : `<p class="hint">No Station is commissioned yet, so there is nowhere to launch.</p>`}
			<p class="problem" id="launch-error"></p>
			<div class="acts"><button class="btn" id="launch-go"${ready.length ? "" : " disabled"}>Launch</button><button type="button" class="btn ghost" id="launch-cancel">Cancel</button></div>
		</form>`;
}

const HOME_SECTIONS = [["rule", "Flight Rules", "rules"], ["principle", "Principles", "principles"], ["profile", "Profiles", "profiles"], ["procedure", "Procedures", "procedures"], ["template", "Templates", "templates"]];
const trashable = (path) => path.replace(/\/SKILL\.md$/, "/");

function homeItem(kind, it) {
	if (view.confirm === it.id) {
		return `<div class="doc confirm"><span>Move ${esc(it.title)} to the trash?</span><small><code>${esc(trashable(it.path))}</code> goes to <code>ground-support/studio/.trash/</code>. Lines that refer to it stay as they are.</small>
			<span class="acts"><button class="mini-btn danger" data-trash="${esc(it.id)}">Move to trash</button><button class="mini-btn" data-keep>Keep</button></span></div>`;
	}
	return `<div class="doc"><span>${esc(it.title)}</span><small>${esc(it.path ?? "")}</small>
		<span class="acts">${it.path ? `<button class="mini-btn" data-edit="${esc(it.path)}" data-label="${esc(it.title)}" data-kind="${kind}">Edit</button>` : ""}<button class="mini-btn" data-doc="${esc(it.id)}">Docs</button><button class="mini-btn danger" data-del="${esc(it.id)}">Delete</button></span></div>`;
}

const DECISIONS = [["open", "Reopen"], ["accepted", "Accept"], ["dismissed", "Dismiss"], ["done", "Done"]];
const DECISION_TONE = { open: "var(--hold)", accepted: "var(--info)", dismissed: "var(--muted)", done: "var(--go)" };

const upkeepable = (p) => p.kind === "station-module" && p.state === "accepted" && byId(p.station)?.commissioned && !byId(p.station).sim;

const proposalItem = (p) => `<div class="doc proposal"><span>${esc(p.text)}</span><small><code>${esc(p.missionId)}</code> <span class="mini" style="background:${DECISION_TONE[p.state]}">${esc(p.state)}</span></small>
	<span class="acts">${upkeepable(p) ? `<button class="mini-btn go" data-upkeep="${esc(p.id)}">Launch upkeep</button>` : ""}${DECISIONS.filter(([state]) => state !== p.state).map(([state, label]) => `<button class="mini-btn${state === "accepted" ? " go" : ""}" data-decide="${esc(p.id)}" data-state="${state}">${label}</button>`).join("")}</span></div>`;

function proposalsSection(title, items, key) {
	const live = items.filter((p) => p.state === "open" || p.state === "accepted");
	const closed = items.filter((p) => !live.includes(p));
	const open = items.filter((p) => p.state === "open").length;
	return `<div class="section-head"><span class="kicker">${title} · ${live.length}</span>${open ? `<span class="mini" style="background:var(--hold)">${open} open</span>` : ""}</div>
		${list(live.map(proposalItem), "none")}
		${closed.length ? `<details class="closed" data-closed="${esc(key)}"${view.closedProposals[key] ? " open" : ""}><summary>${closed.length} dismissed or done</summary><div class="roster">${closed.map(proposalItem).join("")}</div></details>` : ""}`;
}

function earthPanel() {
	const home = data.home;
	if (!home) return `<div class="kicker">Home base</div><h2>Mission Control</h2><p class="hint">Loading…</p>`;
	const section = ([kind, title, key]) => `<div class="section-head"><span class="kicker">${title} · ${home[key].length}</span><button class="mini-btn" data-new="${kind}">+ New</button></div>${list(home[key].map((it) => homeItem(kind, it)), "none")}`;
	return `<div class="kicker">Home base</div><h2>Mission Control</h2><p>What every mission can carry from home. Edit, add or delete it here, or open it in Docs.</p>
		<button class="mini-btn go" data-launch>Launch a mission</button>
		<div class="kicker">Crew Roster</div>
		<div class="roster">${home.roster.map((r) => `<div class="row"><b>${esc(r.label)}</b><small>${esc([r.provider, r.harness, r.model].join(" · "))}</small></div>`).join("")}</div>
		${proposalsSection("Sample Returns", data.proposals.filter((p) => p.kind === "sample-return"), "earth")}
		${HOME_SECTIONS.map(section).join("")}
		${backButton}`;
}

function editorCard() {
	const e = view.edit;
	return `<div class="kicker">Editing · ${esc(e.kind)}</div><h2>${esc(e.label)}</h2><code>${esc(e.path)}</code>
		${e.error ? `<p class="problem">${esc(e.error)}</p>` : ""}
		${e.conflict ? `<p class="hint">Your edits are still here and nothing was written. Reload to start again from what is on disk now.</p><button class="mini-btn" id="edit-reload">Reload from disk</button>` : ""}
		<textarea id="edit-src" class="source" spellcheck="false" aria-label="${esc(e.path)}"></textarea>
		<p class="problem" id="edit-warn" aria-live="polite"></p>
		<div class="acts"><button class="btn" id="edit-save">Save</button><button class="btn ghost" id="edit-cancel">Cancel</button></div>`;
}

function formCard() {
	const { kind } = view.form;
	const [label, hint] = KIND_HINTS[kind];
	return `<div class="kicker">New · ${KIND_NAMES[kind]}</div><h2>New ${KIND_NAMES[kind]}</h2>
		<form id="new-form" class="new-form">
			<label>Name<span class="name-field">${kind === "principle" ? "<span>principle-</span>" : ""}<input name="itemName" required pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="no-secrets" autocomplete="off"></span></label>
			<label>Title<input name="title" placeholder="Defaults to the name" autocomplete="off"></label>
			<label>${esc(label)}<textarea name="description" rows="3" required></textarea></label>
			${kind === "rule" ? `<label class="check"><input type="checkbox" name="nonWaivable" checked> Non-Waivable</label><label>Enforced by<textarea name="enforcedBy" rows="2" required placeholder="The runner's gate, a harness permission, branch protection…"></textarea></label>` : ""}
			<p class="hint">${esc(hint)}</p>
			<p class="problem" id="new-error"></p>
			<div class="acts"><button class="btn">Create</button><button type="button" class="btn ghost" id="new-cancel">Cancel</button></div>
		</form>`;
}

function attachCard() {
	return `<div class="kicker">New · Station</div><h2>Attach a Station</h2>
		<p class="hint">Creates <code>stations/&lt;name&gt;.md</code>, not commissioned, with the clone's path, the repository and origin's default branch, then runs the Commissioning checks. When the local path doesn't exist yet, it clones the repository there first.</p>
		<form id="attach-form" class="new-form">
			<label>From GitHub<select name="repo" disabled><option value="">Loading your repositories…</option></select></label>
			<p class="hint" id="attach-repo"></p>
			<label>Name<input name="stationName" required pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="docs-site" autocomplete="off"></label>
			<label>Local path<input name="path" required placeholder="C:\\Users\\you\\Programming\\docs-site" autocomplete="off"></label>
			<label>GitHub repository<input name="repository" required pattern="[A-Za-z0-9][\\w.\\-]*/[\\w.\\-]+" placeholder="owner/name" autocomplete="off"></label>
			<p class="problem" id="attach-error"></p>
			<div class="acts"><button class="btn" id="attach-go">Attach</button><button type="button" class="btn ghost" id="attach-cancel">Cancel</button></div>
		</form>`;
}

function commissioning(st) {
	const c = view.checks[st.id] ?? {};
	const passing = c.list ? c.list.filter((item) => item.ok).length : 0;
	const state = st.commissioned ? `<p>Commissioned${st.commissionedOn ? ` on ${esc(st.commissionedOn)}` : ""}. Recheck runs the same checks again and changes nothing.</p>` : `<p class="hint">Under construction. Every check runs for real against the clone and GitHub, and Commission marks the entry commissioned only when all of them pass.</p>`;
	const items = c.list ? `<ul class="checklist">${c.list.map((item) => `<li class="${item.ok ? "ok" : "bad"}"><span class="mark" aria-label="${item.ok ? "passes" : "fails"}">${item.ok ? "&#10003;" : "&#10007;"}</span><span><b>${esc(item.label)}</b><small>${esc(item.detail)}</small>${item.ok ? "" : `<small class="fix">Fix: ${esc(item.fix)}</small>`}</span></li>`).join("")}</ul>` : "";
	return `<div class="kicker">Commissioning${c.list ? ` · ${passing} of ${c.list.length} pass` : ""}</div>${state}
		${c.running ? `<p class="hint">Running the checks…</p>` : ""}
		${c.error ? `<p class="problem">${esc(c.error)}</p>` : ""}
		${c.refusal ? `<div class="refusal"><b>Commission refused.</b> ${esc(c.refusal)}</div>` : ""}
		${items}
		<div class="acts"><button class="mini-btn" data-recheck="${esc(st.id)}"${c.running ? " disabled" : ""}>${c.list ? "Recheck" : "Run the checks"}</button>${st.commissioned ? "" : `<button class="mini-btn go" data-commission="${esc(st.id)}"${c.running ? " disabled" : ""}>Commission</button>`}${st.commissioned || st.sim ? "" : `<button class="mini-btn" data-capcom-commission="${esc(st.id)}"${c.running ? " disabled" : ""}>Commission with CAPCOM</button>`}</div>`;
}

function designSection(st) {
	const look = view.looks[st.id]?.look ?? lookOf(st), d = view.looks[st.id];
	return `<div class="section-head"><span class="kicker">Planet design</span><span class="mini" style="background:${st.skyport ? "var(--go)" : "var(--muted)"}">${st.skyport ? "chosen" : "from its name"}</span></div>
		<form id="design-form" class="new-form design">
			<svg class="preview" id="design-preview" viewBox="0 0 260 200" role="img" aria-label="Preview of ${esc(st.id)}">${previewSvg(st, look)}</svg>
			<label>Surface<select name="surface">${STYLES.map((s) => `<option value="${s}"${s === look.style ? " selected" : ""}>${s}</option>`).join("")}</select></label>
			<fieldset class="swatches"><legend>Palette</legend>${DESIGNS.map((dz, j) => `<label class="swatch" title="Palette ${j + 1}"><input type="radio" name="palette" value="${j}"${j === look.palette ? " checked" : ""} aria-label="Palette ${j + 1}"><span style="background:radial-gradient(circle at 32% 28%, ${dz.pal[0]}, ${dz.pal[1]} 45%, ${dz.pal[2]})"></span></label>`).join("")}</fieldset>
			<span class="acts"><label class="check"><input type="checkbox" name="ring"${look.ring ? " checked" : ""}> Ring</label><label class="check"><input type="checkbox" name="moon"${look.moon ? " checked" : ""}> Moon</label></span>
			<p class="hint">Saved as <code>"skyport"</code> in this entry's json block.</p>
			<p class="problem" id="design-error">${esc(d?.error ?? "")}</p>
			<div class="acts"><button class="mini-btn go" id="design-save"${d && !d.saving ? "" : " disabled"}>Save design</button><button type="button" class="mini-btn" id="design-undo"${d ? "" : " hidden"}>Back to saved</button></div>
		</form>`;
}

function stationPanel(id) {
	const st = byId(id);
	if (!st) return overview();
	const missions = data.statuses.filter((s) => s.station === id);
	const flying = missions.filter((s) => ROCKETS.some((r) => r.id === s.missionId && r.mode !== "landed"));
	const done = missions.filter((s) => !flying.includes(s));
	const tags = [st.sim ? ["Sim Station", "var(--info)"] : null, st.commissioned ? ["commissioned", "var(--go)"] : ["not commissioned", "var(--stop)"]].filter(Boolean);
	return `<div class="kicker">Station</div><h2 style="color:${st.pal[0]}">${esc(st.id)}</h2>
		<div class="tags">${tags.map(([t, c]) => `<span class="tag" style="background:${c}">${esc(t)}</span>`).join("")}</div>
		<p>${esc(st.description)}</p>
		${st.problem ? `<p class="problem">The runner can't read this entry: ${esc(st.problem)}</p>` : ""}
		<button class="mini-btn" data-edit="stations/${esc(st.id)}.md" data-label="${esc(st.id)}" data-kind="Station Catalog entry" data-station="${esc(st.id)}">Edit Catalog entry</button>
		${st.sim ? "" : designSection(st)}
		${commissioning(st)}
		<div class="runner">${plural(st.landed, "mission")} landed · ${flying.length} active</div>
		<div class="kicker">Missions</div>${list(flying.map(shipButton), "Nothing heading here right now.")}
		${done.length ? `<ul class="plain">${done.map((s) => `<li><code>${esc(s.missionId)}</code> ${esc(labelOf(s))}</li>`).join("")}</ul>` : ""}
		${proposalsSection("Proposals", data.proposals.filter((p) => p.kind === "station-module" && p.station === id), `station:${id}`)}
		<div class="kicker">Checks · ${st.checks.length}</div>
		${st.checks.length ? `<ul class="checks">${st.checks.map((c) => `<li><b>${esc(c.name)}</b>${c.cases ? ` <span class="mini">runs one test</span>` : ""}<code>${esc(c.argv.join(" "))}</code></li>`).join("")}</ul>` : `<p class="hint">none</p>`}
		<div class="kicker">Test paths</div>${chips(st.testPaths)}
		<div class="kicker">Skills</div>${chips(st.skills, "none found in .agents/skills/")}
		<div class="kicker">Setup</div>${chips(st.setup)}
		<div class="kicker">Environment</div>${chips(st.env)}
		${backButton}`;
}

function rocketPanel(id) {
	const s = statusOf(id);
	if (!s) return overview();
	const color = colorOf(id), tone = toneOf(s), rk = rocketOf(s);
	const pips = `<div class="pips">${stagesOf(s).map(([n], j) => `<span><i style="background:${pipColors(rk)[j]}"></i>${n}</span>`).join("")}</div>`;
	const b = s.budget;
	const budgets = [["Charged", `${b.charged}/${b.retryBudget}`], ["Attempts", `${b.attempts}/${b.ceiling}`], ["Review rounds", `${b.reviewRounds}/${b.reviewLimit}`]];
	const last = s.lastAttempt;
	const kit = s.kit;
	const facts = [s.scopeLockId !== undefined ? `Scope Lock ${s.scopeLockId}` : null, s.pullRequest !== undefined ? `PR #${s.pullRequest}` : null, s.head ? `head ${s.head.slice(0, 7)}` : null, s.landed ? `merged as ${s.landed.mergedSha.slice(0, 7)} by ${s.landed.mergedBy}` : null].filter(Boolean);
	const detail = view.details[id] ?? (view.detail?.status.missionId === id ? view.detail : null);
	const docsHtml = detail?.docs?.length
		? `<div class="kicker">Mission Documents · ${detail.docs.length}</div><div class="roster">${detail.docs.map((d) => docAccordion(d, `rocket:${id}:${d.id}`, (s.stage === "awaiting-approval" && d.id === "pre-launch-packet") || (s.stage === "awaiting-go" && d.id === "review-verdict"))).join("")}</div>`
		: "";
	const log = !detail ? `<p class="hint">Loading the Mission Log…</p>`
		: detail.logProblem ? `<p class="problem">${esc(detail.logProblem)}</p>`
		: detail.log.length ? `<ol class="timeline">${detail.log.map((e) => `<li><time>${esc(when(e.at))}</time><b>${esc(e.kind)}</b>${e.summary ? `<span>${esc(e.summary)}</span>` : ""}</li>`).join("")}</ol>`
		: `<p class="hint">No entries yet.</p>`;
	const missionHolds = data.questions.filter((q) => (s.workflowRunId && q.runId === s.workflowRunId) || q.request.title.includes(id));
	const wf = s.workflowRunId ? view.workflows[s.workflowRunId] : null;
	const wfHtml = !s.workflowRunId ? ""
		: !wf ? `<div class="kicker">Workflow</div><p class="hint">Loading workflow ${esc(s.workflowRunId.slice(0, 12))}…</p>`
		: wf.error ? `<div class="kicker">Workflow</div><p class="hint">${esc(wf.error)}</p>`
		: `<div class="kicker">Workflow · ${esc(wf.run.status)}</div>
			<p class="hint"><code>${esc(wf.run.runId.slice(0, 12))}</code> · ${esc(wf.run.title)}</p>
			${wf.steps.length ? `<ol class="timeline">${wf.steps.map((st) => `<li><b>${esc(st.name)}</b><span>${esc(st.status)}${st.threadId ? ` · thread ${esc(st.threadId.slice(0, 12))}` : ""}</span></li>`).join("")}</ol>` : ""}`;
	const threadEntries = Object.entries(s.threads ?? {});
	const threadsHtml = threadEntries.length
		? `<div class="kicker">Role Threads · ${threadEntries.length}</div><div class="roster">${threadEntries.map(([role, tid]) => `<div class="row"><b>${esc(role)}</b><small><code>${esc(tid)}</code></small></div>`).join("")}</div>`
		: "";
	const policyHtml = s.holds
		? `<table class="kv"><tr><td>Profile</td><td><code>${esc(s.profile)}</code></td></tr><tr><td>Review</td><td><code>${esc(s.review ?? "single")}</code></td></tr><tr><td>Pre-launch</td><td><code>${esc(s.holds.preLaunch)}</code></td></tr><tr><td>Land</td><td><code>${esc(s.holds.land)}</code></td></tr></table>`
		: "";
	return `<div class="kicker">Bound for ${esc(s.station)}</div><h2 style="color:${esc(color)}">${esc(id)}</h2>
		<span class="tag" style="background:${TONE[tone]}">${esc(labelOf(s))}</span>
		${pips}
		${holdsSection(missionHolds)}
		<div class="kicker">Rocket colour</div>
		<div class="swatches">${data.prefs.rocketColors.map((c) => `<button class="swatch-btn" data-color="${esc(c)}" aria-pressed="${c === color}" aria-label="Rocket colour ${esc(c)}" style="background:${esc(c)}"></button>`).join("")}</div>
		<div class="runner">${esc(s.detail)}</div>
		${facts.length ? `<p class="hint">${esc(facts.join(" · "))}</p>` : ""}
		${policyHtml}
		<div class="stats three">${budgets.map(([l, v]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join("")}</div>
		${last ? `<div class="kicker">Last attempt</div><p><b>${esc(last.gate)}</b> ${esc(last.verdict)} · ${esc(when(last.at))}</p>${last.reasons.length ? `<ul class="plain">${last.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}` : ""}
		${threadsHtml}
		${wfHtml}
		${docsHtml}
		${kit ? `<div class="kicker">Kit Manifest</div>
			<table class="kv"><tr><td>Harness</td><td>${esc(kit.harness)}</td></tr><tr><td>Profile</td><td><code>${esc(kit.profile)}</code></td></tr><tr><td>Procedure</td><td><code>${esc(kit.procedure)}</code></td></tr></table>
			<div class="kicker">Flight Rules · ${kit.flightRules.length}</div>${chips(kit.flightRules)}
			<div class="kicker">Principles · ${kit.principles.length}</div>${chips(kit.principles)}
			${kit.roles?.length ? `<div class="kicker">Roles · ${kit.roles.length}</div>${chips(kit.roles)}` : ""}
			<div class="kicker">Station skills · ${kit.stationSkills.length}</div>${chips(kit.stationSkills)}` : ""}
		<div class="kicker">Mission Log</div>${log}
		${backButton}`;
}

const panelHtml = (panel) => (panel.kind === "earth" ? earthPanel() : panel.kind === "station" ? stationPanel(panel.id) : panel.kind === "rocket" ? rocketPanel(panel.id) : overview());
const editDirty = () => Boolean(view.edit) && view.edit.draft !== view.edit.original;
const busy = () => Boolean(view.edit || view.form);

function showPanel(panel) {
	if (editDirty()) {
		$("#edit-warn").textContent = "You have unsaved changes. Save or Cancel first.";
		return;
	}
	Object.assign(view, { panel, edit: null, form: null, confirm: null, note: null });
	renderCard();
	const st = panel.kind === "station" && byId(panel.id);
	if (st && !st.commissioned && !view.checks[st.id]) recheck(st.id);
}

function renderCard() {
	const card = cardEl();
	$("#skyport .stage").classList.toggle("editing", busy());
	if (view.edit) return wireEditor(card);
	if (view.form) return view.form.kind === "attach" ? wireAttach(card) : view.form.kind === "launch" ? wireLaunch(card) : wireForm(card);
	const note = view.note ? `<p class="note ${view.note.tone}">${esc(view.note.text)}</p>` : "";
	card.innerHTML = note + panelHtml(view.panel);
	card.querySelectorAll("[data-rk]").forEach((b) => b.addEventListener("click", () => { const s = statusOf(b.dataset.rk); if (byId(s.station)) focusStation(s.station, false); pickRocket(s.missionId); }));
	card.querySelectorAll("[data-st]").forEach((b) => b.addEventListener("click", () => focusStation(b.dataset.st)));
	card.querySelectorAll("[data-doc]").forEach((b) => b.addEventListener("click", () => openDocs(b.dataset.doc)));
	card.querySelector("#back")?.addEventListener("click", unfocus);
	card.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => openEditor(b.dataset.edit, b.dataset.label, b.dataset.kind, b.dataset.station)));
	card.querySelectorAll("[data-new]").forEach((b) => b.addEventListener("click", () => { view.form = { kind: b.dataset.new }; renderCard(); }));
	card.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => { view.confirm = b.dataset.del; renderCard(); }));
	card.querySelectorAll("[data-reason]").forEach((el) => el.addEventListener("input", () => { view.holdReasons[el.dataset.reason] = el.value; }));
	card.querySelectorAll("[data-signal-run]").forEach((b) => b.addEventListener("click", () => answerHold(b.dataset.signalRun, b.dataset.signalWait, b.dataset.signalChoice, b.dataset.signalReason === "1")));
	card.querySelector("[data-refresh-holds]")?.addEventListener("click", () => load(["questions"]));
	card.querySelector("[data-keep]")?.addEventListener("click", () => { view.confirm = null; renderCard(); });
	card.querySelector("[data-trash]")?.addEventListener("click", (e) => trash(e.currentTarget.dataset.trash));
	card.querySelector("[data-attach]")?.addEventListener("click", () => { view.form = { kind: "attach" }; renderCard(); });
	card.querySelectorAll("[data-launch]").forEach((b) => b.addEventListener("click", () => { view.form = { kind: "launch" }; renderCard(); }));
	card.querySelectorAll("[data-refresh]").forEach((b) => b.addEventListener("click", () => refreshThread(b.dataset.refresh)));
	card.querySelectorAll("form[data-msg]").forEach((f) => {
		f.text.addEventListener("input", () => (view.drafts[f.dataset.msg] = f.text.value));
		f.addEventListener("submit", (e) => { e.preventDefault(); sendToCapcom(f.dataset.msg, f.text.value); });
	});
	card.querySelector("[data-recheck]")?.addEventListener("click", (e) => recheck(e.currentTarget.dataset.recheck));
	card.querySelector("[data-commission]")?.addEventListener("click", (e) => commission(e.currentTarget.dataset.commission));
	card.querySelector("[data-capcom-commission]")?.addEventListener("click", (e) => commissionWithCapcom(e.currentTarget.dataset.capcomCommission));
	card.querySelectorAll("[data-upkeep]").forEach((b) => b.addEventListener("click", () => { b.disabled = true; upkeep(b.dataset.upkeep); }));
	card.querySelectorAll("[data-color]").forEach((b) => b.addEventListener("click", () => pickColor(view.panel.id, b.dataset.color)));
	card.querySelectorAll("[data-decide]").forEach((b) => b.addEventListener("click", () => decide(b.dataset.decide, b.dataset.state)));
	card.querySelectorAll("details[data-closed]").forEach((d) => d.addEventListener("toggle", () => (view.closedProposals[d.dataset.closed] = d.open)));
	card.querySelectorAll("details[data-open-doc]").forEach((d) => d.addEventListener("toggle", () => (view.openDocs[d.dataset.openDoc] = d.open)));
	const design = card.querySelector("#design-form");
	if (design) wireDesign(card, design, view.panel.id);
}

let colorPicks = Promise.resolve(), colorPick = 0;
async function pickColor(id, color) {
	const ticket = ++colorPick;
	const sent = colorPicks.then(() => setRocketColor(id, color)).catch((error) => ({ ok: false, error: `Couldn't save the colour: ${error.message}` }));
	colorPicks = sent;
	const out = await sent;
	if (out.ok) data.prefs.rockets[id] = color;
	if (ticket !== colorPick) return;
	if (!out.ok) {
		view.note = { text: out.error, tone: "stop" };
		if (!busy()) renderCard();
		return;
	}
	build();
	render();
	if (!busy()) renderCard();
}

let decisions = Promise.resolve(), decisionNote = null;
async function decide(id, state) {
	const sent = decisions.then(() => setProposalState(id, state)).catch((error) => ({ ok: false, error: `Couldn't save the decision: ${error.message}` }));
	decisions = sent;
	const out = await sent;
	if (out.ok) {
		data.proposals = data.proposals.map((p) => (p.id === id ? { ...p, state } : p));
		if (decisionNote && view.note === decisionNote) view.note = null;
	} else view.note = decisionNote = { text: out.error, tone: "stop" };
	if (!busy()) renderCard();
}

async function upkeep(id) {
	const out = await launchUpkeep(id).catch((error) => ({ ok: false, error: `Couldn't launch upkeep: ${error.message}` }));
	view.note = out.ok ? { text: `Launched ${out.title} (thread ${out.threadId}). CAPCOM runs Station Upkeep and gives you a pull request to review.`, tone: "go" } : { text: out.error, tone: "stop" };
	if (out.ok) return load(["launches"]);
	if (!busy()) renderCard();
}

function withLook(content, look) {
	const block = /```json\n([\s\S]*?)\n```/.exec(content);
	if (!block) throw new Error("this entry has no json block to keep its design in");
	const parsed = JSON.parse(block[1]);
	const value = `{ ${Object.entries(look).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(", ")} }`;
	const body = "skyport" in parsed
		? block[1].replace(/"skyport"\s*:\s*\{[^{}]*\}/, () => `"skyport": ${value}`)
		: block[1].replace(/\s*\}\s*$/, () => `${Object.keys(parsed).length ? "," : ""}\n  "skyport": ${value}\n}`);
	if (JSON.stringify(JSON.parse(body).skyport) !== JSON.stringify(look)) throw new Error("couldn't place the design in this entry's json block; use Edit Catalog entry");
	return `${content.slice(0, block.index)}\`\`\`json\n${body}\n\`\`\`${content.slice(block.index + block[0].length)}`;
}

function wireDesign(card, form, id) {
	const st = byId(id), path = `stations/${id}.md`;
	const readBase = () => readFile(path).catch((error) => ({ ok: false, error: `Couldn't read ${path}: ${error.message}` }));
	form.addEventListener("input", () => {
		const draft = (view.looks[id] ??= { base: readBase() });
		draft.look = { style: form.surface.value, palette: Number(form.palette.value), ring: form.ring.checked, moon: form.moon.checked };
		card.querySelector("#design-preview").innerHTML = previewSvg(st, draft.look);
		card.querySelector("#design-save").disabled = Boolean(draft.saving);
		card.querySelector("#design-undo").hidden = false;
		build();
		render();
	});
	card.querySelector("#design-undo")?.addEventListener("click", () => {
		delete view.looks[id];
		build();
		render();
		renderCard();
	});
	form.addEventListener("submit", async (e) => {
		e.preventDefault();
		const draft = view.looks[id];
		if (!draft?.look || draft.saving) return;
		const sent = draft.look;
		Object.assign(draft, { saving: true, error: null });
		card.querySelector("#design-save").disabled = true;
		const fail = (error) => {
			Object.assign(draft, { saving: false, error });
			if (showingStation(id)) renderCard();
		};
		const base = await draft.base;
		if (view.looks[id] !== draft) return;
		if (!base.ok) {
			draft.base = readBase();
			return fail(base.error);
		}
		let next;
		try {
			next = withLook(base.content, sent);
		} catch (error) {
			return fail(`Couldn't save the design: ${error.message}`);
		}
		const out = await saveFile(path, next, base.hash).catch((error) => ({ ok: false, conflict: false, error: `Couldn't save: ${error.message}` }));
		if (!out.ok) {
			if (view.looks[id] !== draft) return;
			draft.base = readBase();
			return fail(out.conflict ? `${CONFLICT}. Nothing was written. It has been read again, so Save design applies your design to what is on disk now.` : out.error);
		}
		if (view.looks[id] === draft) {
			if (draft.look === sent) delete view.looks[id];
			else Object.assign(draft, { saving: false, base: Promise.resolve({ ok: true, content: next, hash: out.hash }) });
			view.note = { text: `Saved the planet design to ${path}.`, tone: "go" };
		}
		await load(["stations"]);
	});
}

function wireAttach(card) {
	card.innerHTML = attachCard();
	const form = card.querySelector("#attach-form");
	form.stationName.focus();
	card.querySelector("#attach-cancel").addEventListener("click", () => { view.form = null; renderCard(); });
	const about = card.querySelector("#attach-repo");
	listRepos().catch((error) => ({ ok: false, error: `Couldn't list your GitHub repositories: ${error.message}` })).then((out) => {
		if (!form.isConnected) return;
		const repos = out.ok ? out.repos : [];
		form.repo.innerHTML = `<option value="">${!out.ok ? "Fill in the fields below" : repos.length ? "Choose a repository, or fill in the fields below" : "Every repository is attached or archived"}</option>${repos.map((r, j) => `<option value="${j}">${esc(r.repository)} · ${esc(r.visibility)}</option>`).join("")}`;
		form.repo.disabled = !repos.length;
		if (!out.ok) about.textContent = out.error;
		form.repo.addEventListener("change", () => {
			const r = repos[Number(form.repo.value)];
			if (form.repo.value === "" || !r) return (about.textContent = "");
			form.stationName.value = r.station;
			form.repository.value = r.repository;
			form.path.value = r.path;
			about.textContent = `${r.visibility}${r.description ? ` · ${r.description}` : ""}${r.visibility === "private" ? ". GitHub Free doesn't protect branches on private repositories, so its branch protection check can't pass there." : ""}`;
		});
	});
	form.addEventListener("submit", async (e) => {
		e.preventDefault();
		const go = card.querySelector("#attach-go");
		go.disabled = true;
		go.textContent = "Attaching and checking…";
		const name = form.stationName.value.trim();
		const out = await attachStation({ name, path: form.path.value.trim(), repository: form.repository.value.trim() }).catch((error) => ({ ok: false, error: `Couldn't attach: ${error.message}` }));
		if (!form.isConnected) return;
		if (!out.ok) {
			go.disabled = false;
			go.textContent = "Attach";
			return (card.querySelector("#attach-error").textContent = out.error);
		}
		view.form = null;
		view.checks[name] = { list: out.checklist };
		await load(["stations"]);
		focusStation(name);
		view.note = { text: `Attached ${name} as ${out.path}. Fill in its checks and test paths with Edit Catalog entry, then Recheck.`, tone: "go" };
		renderCard();
	});
}

function wireLaunch(card) {
	card.innerHTML = launchCard();
	const form = card.querySelector("#launch-form");
	form.request.focus();
	card.querySelector("#launch-cancel").addEventListener("click", () => { view.form = null; renderCard(); });
	form.addEventListener("submit", async (e) => {
		e.preventDefault();
		const go = card.querySelector("#launch-go");
		go.disabled = true;
		go.textContent = "Launching…";
		const out = await launchMission({
			station: form.station.value,
			profile: form.profile.value,
			preLaunch: form.preLaunch.value,
			land: form.land.value,
			request: form.request.value,
			missionId: form.missionId.value.trim(),
		}).catch((error) => ({ ok: false, error: `Couldn't launch: ${error.message}` }));
		if (!form.isConnected) return;
		if (!out.ok) {
			go.disabled = false;
			go.textContent = "Launch";
			return (card.querySelector("#launch-error").textContent = out.error);
		}
		Object.assign(view, { form: null, panel: { kind: "overview" }, note: { text: `Launched ${out.title} (thread ${out.threadId}). CAPCOM will dock the mission, and its rocket appears on its gantry once mc dock runs.`, tone: "go" } });
		await load(["launches"]);
	});
}

const showingCapcom = () => !busy() && view.panel.kind === "overview";

async function refreshThread(id) {
	view.threads[id] = { ...view.threads[id], loading: true, error: null };
	if (showingCapcom()) renderCard();
	const out = await showThread(id).catch((error) => ({ ok: false, error: `Couldn't read the thread: ${error.message}` }));
	view.threads[id] = { ...view.threads[id], loading: false, ...(out.ok ? { view: out } : { error: out.error }) };
	if (showingCapcom()) renderCard();
}

async function sendToCapcom(id, text) {
	view.threads[id] = { ...view.threads[id], sending: true, error: null, sent: null };
	if (showingCapcom()) renderCard();
	const out = await messageCapcom(id, text).catch((error) => ({ ok: false, error: `Couldn't send: ${error.message}` }));
	view.threads[id] = { ...view.threads[id], sending: false, ...(out.ok ? { sent: `Sent to CAPCOM: ${text.trim()}` } : { error: out.error }) };
	if (out.ok) view.drafts[id] = "";
	if (showingCapcom()) renderCard();
}

const showingStation = (id) => !busy() && view.panel.kind === "station" && view.panel.id === id;

async function recheck(id) {
	view.checks[id] = { ...view.checks[id], running: true, error: null, refusal: null };
	if (showingStation(id)) renderCard();
	const out = await checkStation(id);
	view.checks[id] = out.ok ? { list: out.checklist } : { list: view.checks[id].list, error: out.error };
	if (showingStation(id)) renderCard();
}

async function commission(id) {
	view.checks[id] = { ...view.checks[id], running: true, error: null, refusal: null };
	if (showingStation(id)) renderCard();
	const out = await commissionStation(id);
	if (out.ok) {
		view.checks[id] = { list: out.checklist };
		view.note = { text: `Commissioned ${id} on ${out.on}.`, tone: "go" };
		return load(["stations"]);
	}
	view.checks[id] = out.checklist ? { list: out.checklist, refusal: out.error } : { list: view.checks[id].list, error: out.error };
	if (showingStation(id)) renderCard();
}

async function commissionWithCapcom(id) {
	view.checks[id] = { ...view.checks[id], running: true, error: null, refusal: null };
	if (showingStation(id)) renderCard();
	const out = await launchCommissioning(id).catch((error) => ({ ok: false, error: `Couldn't launch: ${error.message}` }));
	view.checks[id] = out.ok ? { list: out.checklist } : { list: view.checks[id].list, error: out.error };
	if (out.ok) {
		view.note = { text: `Launched ${out.title} (thread ${out.threadId}). CAPCOM runs Station Upkeep and gives you a pull request to review.`, tone: "go" };
		return load(["launches"]);
	}
	if (showingStation(id)) renderCard();
}

function wireEditor(card) {
	card.innerHTML = editorCard();
	const src = card.querySelector("#edit-src");
	src.value = view.edit.draft;
	src.addEventListener("input", () => (view.edit.draft = src.value));
	src.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); e.stopPropagation(); saveEdit(); } });
	card.querySelector("#edit-save").addEventListener("click", saveEdit);
	card.querySelector("#edit-cancel").addEventListener("click", () => closeEditor(null));
	card.querySelector("#edit-reload")?.addEventListener("click", () => openEditor(view.edit.path, view.edit.label, view.edit.kind, view.edit.station, true));
}

function wireForm(card) {
	card.innerHTML = formCard();
	const form = card.querySelector("#new-form");
	form.itemName.focus();
	card.querySelector("#new-cancel").addEventListener("click", () => { view.form = null; renderCard(); });
	form.addEventListener("submit", async (e) => {
		e.preventDefault();
		const kind = view.form.kind;
		const out = await createItem({ kind, name: form.itemName.value, title: form.title.value, description: form.description.value, nonWaivable: form.nonWaivable?.checked === true, enforcedBy: form.enforcedBy?.value ?? "" });
		if (!out.ok) return (card.querySelector("#new-error").textContent = out.error);
		view.form = null;
		await load(["home"]);
		openEditor(out.path, form.title.value.trim() || out.id.split(":")[1], kind);
	});
}

async function openEditor(path, label, kind, station, discard = false) {
	if (editDirty() && !discard) return;
	const file = await readFile(path);
	if (!file.ok) {
		Object.assign(view, { edit: null, note: { text: file.error, tone: "stop" } });
		return renderCard();
	}
	Object.assign(view, { form: null, confirm: null, note: null, edit: { path, label, kind: KIND_NAMES[kind] ?? kind, station, hash: file.hash, original: file.content, draft: file.content, error: null, conflict: false } });
	renderCard();
	cardEl().querySelector("#edit-src").focus();
}

function closeEditor(note) {
	Object.assign(view, { edit: null, note });
	renderCard();
}

async function saveEdit() {
	const e = view.edit;
	if (!e || e.saving) return;
	const sent = e.draft;
	e.saving = true;
	try {
		const out = await saveFile(e.path, sent, e.hash).catch((error) => ({ ok: false, conflict: false, error: `Couldn't save: ${error.message}` }));
		if (view.edit !== e) return;
		if (!out.ok) {
			Object.assign(e, { error: out.conflict ? CONFLICT : out.error, conflict: out.conflict });
			return renderCard();
		}
		Object.assign(e, { hash: out.hash, original: sent, error: null, conflict: false });
		await load(["stations", "home"]);
		if (view.edit !== e) return;
		const problem = e.station && data.stations.find((st) => st.name === e.station)?.problem;
		if (problem) {
			e.error = `Saved, but the runner can't read this entry: ${problem}`;
			return renderCard();
		}
		if (e.draft === sent) closeEditor({ text: `Saved ${e.path}.`, tone: "go" });
	} finally {
		e.saving = false;
	}
}

async function trash(id) {
	const out = await deleteItem(id);
	Object.assign(view, { confirm: null, note: out.ok ? { text: `Moved to ${out.trashed}.`, tone: "go" } : { text: out.error, tone: "stop" } });
	await load(["home"]);
}

async function answerHold(runId, wait, choice, requireReason) {
	const key = `${runId}:${wait}`;
	const reason = (view.holdReasons[key] ?? "").trim();
	if (requireReason && !reason) {
		view.note = { text: `Enter a reason before selecting ${choice}.`, tone: "stop" };
		return renderCard();
	}
	view.signaling[key] = true;
	renderCard();
	const out = await signalWorkflow({ runId, wait, choice, ...(reason ? { reason } : {}) }).catch((error) => ({ ok: false, error: `Couldn't signal Hold: ${error.message}` }));
	delete view.signaling[key];
	if (out.ok) {
		delete view.holdReasons[key];
		view.note = { text: `Sent "${choice}" to workflow run ${runId.slice(0, 12)}.`, tone: "go" };
		return load(["questions", "status"]);
	}
	view.note = { text: out.error, tone: "stop" };
	if (!busy()) renderCard();
}

async function fetchMissionDetail(id) {
	const res = await fetch(`/api/mission?id=${encodeURIComponent(id)}`);
	const detail = res.ok ? await res.json() : { status: { missionId: id }, log: [], docs: [], logProblem: `Couldn't load the Mission Log (HTTP ${res.status}).` };
	view.details[id] = detail;
	return detail;
}

async function prefetchHoldDocs() {
	const ids = [...new Set(data.questions.map(statusForHold).filter(Boolean).map((s) => s.missionId))];
	if (!ids.length) return;
	let changed = false;
	for (const id of ids) {
		const prev = view.details[id];
		const next = await fetchMissionDetail(id).catch(() => null);
		if (next && JSON.stringify(next.docs) !== JSON.stringify(prev?.docs)) changed = true;
	}
	if (changed && !busy()) renderCard();
}

async function pickRocket(id) {
	showPanel({ kind: "rocket", id });
	view.detail = await fetchMissionDetail(id);
	const runId = view.detail?.status?.workflowRunId;
	if (runId) {
		const wf = await showWorkflow(runId).catch((error) => ({ ok: false, error: error.message }));
		view.workflows[runId] = wf.ok ? wf : { error: wf.error };
	}
	if (!busy() && view.panel.kind === "rocket" && view.panel.id === id) renderCard();
}

function showTab(tab) {
	document.querySelectorAll("[data-tab]").forEach((b) => {
		b.setAttribute("aria-selected", String(b.dataset.tab === tab));
		$(`#${b.dataset.tab}`).hidden = b.dataset.tab !== tab;
	});
	document.querySelectorAll(".docs-tools").forEach((el) => (el.hidden = tab !== "docs"));
	if (tab === "docs") window.dispatchEvent(new Event("resize"));
}

function openDocs(id) {
	showTab("docs");
	window.dispatchEvent(new CustomEvent("studio:open", { detail: id }));
}

async function load(parts) {
	const get = async (path) => {
		const res = await fetch(path);
		const body = await res.json();
		if (!res.ok) throw new Error(`${path}: ${body.error ?? `HTTP ${res.status}`}`);
		return body;
	};
	try {
		if (parts.includes("status")) data.statuses = await get("/api/status");
		if (parts.includes("stations")) data.stations = await get("/api/stations");
		if (parts.includes("home")) data.home = await get("/api/home");
		if (parts.includes("launches")) data.launches = await get("/api/launches");
		if (parts.includes("proposals")) data.proposals = await get("/api/proposals");
		if (parts.includes("questions")) data.questions = (await listQuestions().catch(() => ({ ok: false, questions: [] }))).questions ?? [];
		if (parts.includes("prefs") || !data.prefs.rocketColors.length) data.prefs = await get("/api/prefs").catch(() => data.prefs);
	} catch (error) {
		if (!busy()) cardEl().innerHTML = `<div class="kicker">Skyport</div><h2>Couldn't load the factory's state</h2><p class="problem">${esc(error.message)}</p><p class="hint">The scene keeps the last state it loaded and retries on the next change.</p>`;
		return;
	}
	build();
	render();
	if (!busy()) renderCard();
	if (parts.includes("questions") || parts.includes("status")) prefetchHoldDocs();
	if (view.panel.kind === "rocket" && parts.includes("status")) pickRocket(view.panel.id);
}

document.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
document.querySelectorAll("#skyport [data-filter]").forEach((b) => b.addEventListener("click", () => { view.filter = b.dataset.filter; applyFilter(); }));
window.addEventListener("keydown", (e) => { if (e.key === "Escape" && view.focus && !busy() && !$("#skyport").hidden) unfocus(); });
window.addEventListener("keydown", (e) => {
	if ($("#skyport").hidden || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.("input, textarea, select, [contenteditable]")) return;
	const kind = { "+": "in", "=": "in", "-": "out", _: "out", 0: "reset" }[e.key];
	if (!kind) return;
	e.preventDefault();
	zoomControl(kind);
});
wirePanZoom($("#sky-scene"));
matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", () => {
	build();
	render();
});
window.addEventListener("beforeunload", (e) => { if (editDirty()) e.preventDefault(); });

const events = new EventSource("/api/events");
let pending = new Set();
let timer;
const queue = (parts) => {
	parts.forEach((p) => pending.add(p));
	clearTimeout(timer);
	timer = setTimeout(() => { const next = [...pending]; pending = new Set(); load(next); }, 100);
};
events.addEventListener("status", () => queue(["status", "proposals", "questions"]));
events.addEventListener("change", () => queue(["stations", "home"]));
setInterval(async () => {
	if (document.hidden || busy()) return;
	const next = (await listQuestions().catch(() => null))?.questions;
	if (next && JSON.stringify(next) !== JSON.stringify(data.questions)) {
		data.questions = next;
		renderCard();
		prefetchHoldDocs();
	}
	if (view.panel.kind === "rocket") {
		const s = statusOf(view.panel.id);
		if (s?.workflowRunId) {
			const wf = await showWorkflow(s.workflowRunId).catch(() => null);
			if (wf?.ok && JSON.stringify(wf) !== JSON.stringify(view.workflows[s.workflowRunId])) {
				view.workflows[s.workflowRunId] = wf;
				renderCard();
			}
		}
	}
}, 4000);

showTab(location.hash.length > 1 ? "docs" : "skyport");
load(["status", "stations", "home", "launches", "proposals", "questions", "prefs"]);
