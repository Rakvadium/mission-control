export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const mix = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : /(?:s|x|z|ch|sh)$/.test(word) ? "es" : "s"}`;
export const REDUCED = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
export const CHECK = `<svg class="tick" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12"/><path d="M6.5 12.5l4 4 7-8.5"/></svg>`;
const CLOSE = `<button type="button" class="x" data-act="close" aria-label="Close"><svg width="16" height="16" viewBox="0 0 18 18"><path d="M3 3l12 12M15 3 3 15" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg></button>`;
export const head = (title, sub, extra = "") => `<div class="hd"><div class="kick">${sub}${extra}</div><h1 tabindex="-1">${title}</h1>${CLOSE}</div>`;
export const cards = (a, b, c) => `<div class="card a">${a}</div>${b ? `<div class="card b">${b}</div>` : ""}${c ? `<div class="card c">${c}</div>` : ""}`;
export const shipIcon = (c) => `<svg class="ship" viewBox="0 0 26 34" aria-hidden="true"><path d="M7 20 2 29l7-2zM19 20l5 9-7-2z" fill="${c}"/><path d="M13 1c5 4 7 10 7 16 0 4-1 7-3 10H9c-2-3-3-6-3-10C6 11 8 5 13 1z" fill="#fff" /><path d="M13 1c3 2.5 5 6 6 9.5H7C8 7 10 3.5 13 1z" fill="${c}"/><circle cx="13" cy="16" r="3" fill="${c}"/></svg>`;

export function hash(text) {
	let h = 2166136261;
	for (const c of text) h = Math.imul(h ^ c.codePointAt(0), 16777619);
	return h >>> 0;
}

const DUR = { launch: 2800, land: 2300, cruise: 1500 };
const eio = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function flightPose(m, now) {
	const f = m.flight;
	if (!f) return { p: m.p, kind: null, k: 1, thrust: m.p > 0 && !m.landed && !m.stalled ? 0.55 : 0, flag: m.landed ? 1 : 0 };
	const k = clamp((now - f.t0) / f.dur);
	let e = eio(k), thrust = 0.8, flag = 0;
	if (f.kind === "launch") {
		const q = clamp((k - 0.16) / 0.84);
		e = q < 0.5 ? 2 * q * q : 1 - Math.pow(-2 * q + 2, 2) / 2;
		thrust = k < 0.16 ? 0.3 + k * 4.4 : 1 - smooth(0.75, 1, k) * 0.4;
	} else if (f.kind === "land") {
		const q = clamp(k / 0.58);
		e = smooth(0, 1, q);
		thrust = q < 1 ? 0.9 : 0;
		flag = clamp((k - 0.64) / 0.2);
	}
	return { p: mix(f.from, f.to, e), kind: f.kind, k, thrust, flag };
}

export function fly(m, to, landed) {
	const now = performance.now(), from = flightPose(m, now).p;
	const kind = to === 0 ? null : from < 0.01 ? "launch" : landed ? "land" : "cruise";
	Object.assign(m, { p: to, landed, at: now });
	m.flight = kind && Math.abs(from - to) > 0.001 ? { from, to, t0: now, dur: REDUCED ? 900 : DUR[kind], kind } : null;
	return m.flight?.kind ?? null;
}

export const PITCH = 0.64;
export const SINP = Math.sin(PITCH);
export const SPACING = { x: 10.4, y: 9.6, sectorX: 12.4, sectorY: 11.4, earthX: 15, earthUp: 14, earthDown: 13 };
const ASPECT = 1.95;
const SOLO_MAX = 6;
const SOLO = [[], [-26], [-156, 24], [-156, -34, 30], [-152, -28, 28, 152], [-152, -28, 28, 152, -90], [-152, -28, 28, 152, -90, 90]];
const SECTOR_COLORS = ["#25ad83", "#2f9fd0", "#f2789f", "#f08a3c", "#8a63e6", "#e0b53c", "#5f7bf0", "#d65ad0"];

export function sectorsOf(stations) {
	const named = new Map(), loose = [];
	for (const s of stations) {
		if (!s.system) loose.push(s);
		else named.set(s.system, [...(named.get(s.system) ?? []), s]);
	}
	const groups = [...named].sort(([a], [b]) => a.localeCompare(b)).map(([name, list]) => ({ id: `system:${name}`, name, list }));
	if (loose.length <= SOLO_MAX) groups.push(...loose.map((s) => ({ id: `solo:${s.id}`, name: s.id, list: [s], solo: true })));
	else {
		const sims = loose.filter((s) => s.sim), rest = loose.filter((s) => !s.sim), n = Math.ceil(rest.length / 5);
		const chunks = Array.from({ length: n }, (_, i) => rest.slice(Math.round((i * rest.length) / n), Math.round(((i + 1) * rest.length) / n)));
		groups.push(...chunks.map((list, i) => ({ id: `local:${i + 1}`, name: n > 1 ? `Local system ${i + 1}` : "Local system", list })));
		if (sims.length) groups.push({ id: "local:sim", name: "Sim Stations", list: sims });
	}
	return groups.map((g, i) => ({ ...g, color: SECTOR_COLORS[i % SECTOR_COLORS.length] }));
}

function formation(n, cols) {
	const out = [];
	for (let i = 0, row = 0; i < n; row++) {
		const k = Math.min(cols, n - i), full = k === cols && cols > 1;
		const shift = full && n > cols ? (row % 2 ? 0.2 : -0.2) : 0;
		for (let c = 0; c < k; c++) out.push([(c - (k - 1) / 2 + shift) * SPACING.x, row * SPACING.y + (c % 2 ? 0.9 : -0.9) * (cols > 1 ? 1 : 0)]);
		i += k;
	}
	const ys = out.map((p) => p[1]), mid = (Math.min(...ys) + Math.max(...ys)) / 2;
	const rows = Math.ceil(n / cols);
	return out.map(([x, y]) => [x, (y - mid) * (rows > 1 ? (SPACING.y + 1.9) / SPACING.y : 1)]);
}

export const clearOfEarth = (x, y) => Math.pow(Math.abs(x) / SPACING.earthX, 4) + Math.pow(Math.abs(y) / (y < 0 ? SPACING.earthUp : SPACING.earthDown), 4) >= 1;

export function layout(sectors) {
	const spots = new Map();
	if (sectors.length <= SOLO_MAX && sectors.every((s) => s.list.length === 1)) {
		sectors.forEach((s, i) => {
			const a = (SOLO[sectors.length][i] * Math.PI) / 180;
			spots.set(s.list[0].id, { x: Math.cos(a) * 19, y: Math.sin(a) * 15.5 });
		});
		return finish(spots, sectors);
	}
	let best = null;
	for (const order of orders(sectors)) {
		const plan = pack(order);
		if (!best || plan.cost < best.cost) best = plan;
	}
	for (const [sector, pts] of best.placed) sector.list.forEach((s, i) => spots.set(s.id, { x: pts[i][0], y: pts[i][1] }));
	return finish(spots, sectors);
}

function orders(sectors) {
	const bySize = [...sectors].sort((a, b) => b.list.length - a.list.length), out = [bySize], n = sectors.length;
	let seed = 7;
	for (let t = 0; t < 60; t++) {
		const next = [...bySize];
		for (let i = n - 1; i > 0; i--) {
			seed = (seed * 16807) % 2147483647;
			const j = seed % (i + 1);
			[next[i], next[j]] = [next[j], next[i]];
		}
		out.push(next);
	}
	return out;
}

function pack(order) {
	const placed = [], points = [];
	let bound = [-9, 9, -10, 9], cost = 0;
	for (const sector of order) {
		const n = sector.list.length;
		let best = null;
		for (let cols = n > 2 ? 2 : 1; cols <= Math.min(n, 4); cols++) {
			const shape = formation(n, cols);
			for (let a = 0; a < 360; a += 10) {
				const ux = Math.cos((a * Math.PI) / 180) * 1.5, uy = Math.sin((a * Math.PI) / 180);
				for (let d = 10; d < 160; d += 1) {
					const pts = shape.map(([x, y]) => [x + ux * d, y + uy * d]);
					if (!pts.every(([x, y]) => clearOfEarth(x, y) && points.every((p) => Math.abs(p[0] - x) >= SPACING.sectorX || Math.abs(p[1] - y) >= SPACING.sectorY))) continue;
					const b = [Math.min(bound[0], ...pts.map((p) => p[0] - 4)), Math.max(bound[1], ...pts.map((p) => p[0] + 4)), Math.min(bound[2], ...pts.map((p) => p[1] - 7)), Math.max(bound[3], ...pts.map((p) => p[1] + 4.5))];
					const score = Math.max((b[1] - b[0]) / ASPECT, b[3] - b[2]) + 0.1 * Math.abs(b[0] + b[1]) + 0.25 * Math.hypot(ux * d / 1.5, uy * d) + (ux < 0 && uy > 0.3 ? 3 : 0);
					if (!best || score < best.score) best = { score, pts, b };
					break;
				}
			}
		}
		placed.push([sector, best.pts]);
		points.push(...best.pts);
		bound = best.b;
		cost = Math.max((bound[1] - bound[0]) / ASPECT, bound[3] - bound[2]) + 0.15 * Math.abs(bound[0] + bound[1]);
	}
	return { cost, placed };
}

function finish(spots, sectors) {
	const labels = new Map(), dots = [];
	for (const s of sectors) {
		const pts = s.list.map((x) => spots.get(x.id)), x = pts.reduce((a, p) => a + p.x, 0) / pts.length, y = Math.min(...pts.map((p) => p.y));
		labels.set(s.id, { x, z: (y - 6.3) / SINP });
	}
	for (const [id, p] of spots) { p.z = p.y / SINP; dots.push(Math.hypot(p.x, p.z)); }
	return { spots, labels, reach: Math.max(12, ...dots) };
}
