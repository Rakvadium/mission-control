const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const LABEL_W = 140, COL_W = 76, LANE_H = 96, TOP = 34, PAD = 30;
const TONE = { done: "var(--go)", refused: "var(--stop)", hold: "var(--hold)" };
const STAGE_TONE = { landed: "done", recovered: "done", hold: "hold", "safe-mode": "hold", "awaiting-approval": "hold", "awaiting-go": "hold", unreadable: "refused" };
const REPLAY_MS = 450;
const LANE_COLORS = ["var(--hold)", "var(--info)", "var(--go)", "#ff9fd0", "#c9b6ff"];

const DEFAULT_LANES = [["flight-director", "Flight Director"], ["capcom", "CAPCOM"], ["crew", "Crew"], ["reviewer", "Reviewer"], ["runner", "Runner"]].map(([id, label]) => ({ id, label, provider: "", model: "" }));

const flight = { profile: "bug-fix", plan: null, planError: "", statuses: [], sims: new Set(), mission: null, log: null, logError: "", shown: null, timer: 0, ticket: 0, keyStep: null };
const lanesNow = () => flight.plan?.lanes ?? DEFAULT_LANES;

const laneTop = (lanes, id) => TOP + Math.max(0, lanes.findIndex((l) => l.id === id)) * LANE_H;
const laneMid = (lanes, id) => laneTop(lanes, id) + LANE_H / 2;
const pt = (x, y) => `${x.toFixed(1)},${y.toFixed(1)}`;
const bez = (p0, p1, p2, p3, t) => {
	const u = 1 - t;
	const f = (k) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k];
	return { x: f("x"), y: f("y") };
};
const toward = (from, to, r) => {
	const d = Math.hypot(to.x - from.x, to.y - from.y) || 1;
	return { x: from.x + ((to.x - from.x) / d) * r, y: from.y + ((to.y - from.y) / d) * r };
};

function wrap(text, max) {
	const lines = [];
	for (const word of String(text).split(" ")) {
		const last = lines.at(-1);
		if (last !== undefined && `${last} ${word}`.length <= max) lines[lines.length - 1] = `${last} ${word}`;
		else lines.push(word);
	}
	return lines;
}

const tspans = (lines, x, y, gap) => lines.map((line, i) => `<tspan x="${x}" y="${(y + (i - (lines.length - 1) / 2) * gap).toFixed(1)}">${esc(line)}</tspan>`).join("");

function lanesSvg(lanes, width) {
	const rows = lanes.map((lane, i) => {
		const y = TOP + i * LANE_H;
		const sub = lane.model ? [lane.provider, lane.model] : [lane.provider];
		return `<rect x="0" y="${y}" width="${width}" height="${LANE_H}" fill="${i % 2 ? "rgba(255,255,255,0.03)" : "transparent"}"/>
			<line x1="0" x2="${width}" y1="${y}" y2="${y}" stroke="rgba(255,255,255,0.08)"/>
			<rect x="0" y="${y + 8}" width="4" height="${LANE_H - 16}" fill="${LANE_COLORS[i % LANE_COLORS.length]}"/>
			<text class="lane-name" x="18" y="${y + LANE_H / 2 - (sub.length * 7)}">${esc(lane.label)}</text>
			${sub.map((s, j) => `<text class="lane-sub" x="18" y="${y + LANE_H / 2 - sub.length * 7 + 18 + j * 15}">${esc(s)}</text>`).join("")}`;
	});
	return `${rows.join("")}<line x1="${LABEL_W}" x2="${LABEL_W}" y1="${TOP}" y2="${TOP + lanes.length * LANE_H}" stroke="rgba(255,255,255,0.14)"/>`;
}

function planLayout(plan) {
	const at = new Map(plan.steps.map((s, i) => [s.id, { x: LABEL_W + 20 + i * COL_W + COL_W / 2, y: laneMid(plan.lanes, s.lane) }]));
	return { at, width: LABEL_W + 20 + plan.steps.length * COL_W + PAD, height: TOP + plan.lanes.length * LANE_H + 16 };
}

function nodeSvg(step, p) {
	const label = step.kind === "gate" ? [step.label] : wrap(step.label, 10);
	const shape =
		step.kind === "gate" ? `<polygon class="shape" points="0,-34 36,0 0,34 -36,0"/>`
		: step.kind === "hold" ? `<rect class="shape" x="-36" y="-22" width="72" height="44" rx="22"/>`
		: `<rect class="shape" x="-33" y="-24" width="66" height="48" rx="12"/>`;
	const what = step.kind === "gate" ? "gate" : step.kind === "hold" ? "Built-in Hold" : "step";
	return `<g class="node ${step.kind}" data-step="${esc(step.id)}" transform="translate(${pt(p.x, p.y)})" tabindex="0" role="button" aria-label="${esc(`${step.label}, ${what}`)}">
		<rect class="ring" x="-40" y="-40" width="80" height="80" rx="16"/>${shape}<text class="node-label" text-anchor="middle" dominant-baseline="central">${tspans(label, 0, 0, 13)}</text></g>`;
}

function edgeSvg(edge, plan, at) {
	const s = at.get(edge.from);
	if (!s) return "";
	const data = `class="edge ${edge.kind}" data-from="${esc(edge.from)}" data-to="${esc(edge.to)}"`;
	if (edge.kind === "hold") {
		const top = laneMid(plan.lanes, edge.to) + 4;
		const lines = wrap(edge.label, 22);
		return `<g ${data}><path d="M${pt(s.x, s.y - 36)} L${pt(s.x, top)}" marker-end="url(#arrow-hold)"/>
			<text class="edge-label" x="${s.x + 6}" y="${top + 26}">${lines.map((line, i) => `<tspan x="${s.x + 6}" dy="${i ? 12 : 0}">${esc(line)}</tspan>`).join("")}</text></g>`;
	}
	const t = at.get(edge.to);
	if (!t) return "";
	if (edge.kind === "main") {
		const d = s.y === t.y ? `M${pt(s.x, s.y)} L${pt(t.x, t.y)}` : `M${pt(s.x, s.y)} C${pt(s.x + COL_W * 0.6, s.y)} ${pt(t.x - COL_W * 0.6, t.y)} ${pt(t.x, t.y)}`;
		return `<g ${data}><path d="${d}"/></g>`;
	}
	const dir = Math.sign(t.y - s.y) || -1;
	if (Math.abs(t.x - s.x) > COL_W * 1.5) {
		const top = laneTop(plan.lanes, plan.steps.find((step) => step.id === edge.to)?.lane);
		const road = dir > 0 ? top + 4 : top + LANE_H - 4;
		const k = Math.sign(t.x - s.x) * 12;
		const d = `M${pt(s.x, s.y + dir * 24)} L${pt(s.x, road - dir * 12)} Q${pt(s.x, road)} ${pt(s.x + k, road)} L${pt(t.x - k, road)} Q${pt(t.x, road)} ${pt(t.x, road + dir * 12)} L${pt(t.x, t.y - dir * 26)}`;
		return `<g ${data}><path d="${d}" marker-end="url(#arrow-refuse)"/>
			<text class="edge-label" x="${(s.x + k * 1.5).toFixed(1)}" y="${(road + 14).toFixed(1)}" text-anchor="${k > 0 ? "start" : "end"}">${esc(edge.label)}</text></g>`;
	}
	const c1 = { x: s.x, y: s.y + dir * 80 };
	const c2 = { x: t.x + 34, y: t.y - dir * 80 };
	const a = toward(s, c1, 38);
	const b = toward(t, c2, 32);
	const mid = bez(a, c1, c2, b, 0.5);
	return `<g ${data}><path d="M${pt(a.x, a.y)} C${pt(c1.x, c1.y)} ${pt(c2.x, c2.y)} ${pt(b.x, b.y)}" marker-end="url(#arrow-refuse)"/>
		<text class="edge-label" x="${mid.x.toFixed(1)}" y="${mid.y.toFixed(1)}" text-anchor="middle">${esc(edge.label)}</text></g>`;
}

const markers = `<defs>
	<marker id="arrow-refuse" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="var(--stop)"/></marker>
	<marker id="arrow-hold" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="var(--hold)"/></marker>
</defs>`;

function renderPlan() {
	const plan = flight.plan;
	if (!plan) {
		$("#plan-canvas").innerHTML = `<p class="problem pad">${esc(flight.planError || "Loading the Flight Plan…")}</p>`;
		return;
	}
	const profiles = plan.profiles?.length ? plan.profiles : [plan.profile.name];
	const select = profiles.length > 1
		? `<select id="plan-profile" aria-label="Profile">${profiles.map((p) => `<option value="${esc(p)}"${p === plan.profile.name ? " selected" : ""}>${esc(p)}</option>`).join("")}</select> · `
		: "";
	$("#plan-sub").innerHTML = `${select}${esc(plan.profile.title)} Profile · ${esc(plan.profile.path)}`;
	$("#plan-profile")?.addEventListener("change", (e) => {
		flight.profile = e.target.value;
		flight.keyStep = null;
		loadPlan();
	});
	const { at, width, height } = planLayout(plan);
	const order = { hold: 0, refuse: 1, main: 2 };
	const edges = [...plan.edges].sort((a, b) => order[a.kind] - order[b.kind]).map((e) => edgeSvg(e, plan, at)).join("");
	$("#plan-canvas").innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Flight Plan for the ${esc(plan.profile.title)} Profile">${markers}${lanesSvg(plan.lanes, width)}${edges}${plan.steps.map((s) => nodeSvg(s, at.get(s.id))).join("")}</svg>`;
	const svg = $("#plan-canvas svg");
	const kept = flight.keyStep;
	svg.querySelectorAll(".node").forEach((node) => {
		node.addEventListener("mouseenter", () => focusStep(node.dataset.step));
		node.addEventListener("mouseleave", () => focusStep(flight.keyStep));
		node.addEventListener("focus", () => focusStep((flight.keyStep = node.dataset.step)));
		node.addEventListener("blur", () => focusStep((flight.keyStep = null)));
	});
	const refocus = kept === null ? null : svg.querySelector(`.node[data-step="${CSS.escape(kept)}"]`);
	if (refocus) refocus.focus();
	else focusStep((flight.keyStep = null));
}

function focusStep(id) {
	const svg = $("#plan-canvas svg");
	if (!svg) return;
	svg.classList.toggle("dim", id !== null);
	const near = new Set(id === null ? [] : [id]);
	svg.querySelectorAll(".edge").forEach((edge) => {
		const on = id !== null && (edge.dataset.from === id || edge.dataset.to === id);
		edge.classList.toggle("on", on);
		if (on) near.add(edge.dataset.from).add(edge.dataset.to);
	});
	svg.querySelectorAll(".node").forEach((node) => node.classList.toggle("on", near.has(node.dataset.step)));
	$("#plan-card").innerHTML = id === null ? planIdleCard() : stepCard(flight.plan.steps.find((s) => s.id === id));
}

const listOr = (items, empty = "nothing") => (items.length ? items.join("") : `<p class="hint">${empty}</p>`);

function planIdleCard() {
	const plan = flight.plan;
	return `<div class="kicker">Flight Plan</div><h2>${esc(plan.profile.title)}</h2><p>${esc(plan.profile.description)}</p>
		${plan.problems.length ? `<div class="kicker">Out of step with the repo</div>${plan.problems.map((p) => `<p class="problem">${esc(p)}</p>`).join("")}` : ""}
		<div class="kicker">Budgets</div>
		${plan.budgets.map((b) => `<div class="row"><b>${esc(b.limit)}</b><small>${esc(b.value)}</small></div>`).join("")}
		<p class="hint">The runner reads <code>retryBudget: ${esc(plan.retryBudget ?? "missing")}</code> from <code>${esc(plan.profile.path)}</code>.</p>
		<div class="kicker">Key</div>
		<ul class="key">
			<li><svg viewBox="0 0 40 20"><line x1="2" y1="10" x2="38" y2="10" class="k-main"/></svg>main path</li>
			<li><svg viewBox="0 0 40 20"><path d="M2,16 C14,0 26,0 38,16" class="k-refuse"/></svg>refusal back to the Crew</li>
			<li><svg viewBox="0 0 40 20"><line x1="2" y1="10" x2="38" y2="10" class="k-hold"/></svg>hold for the Flight Director</li>
			<li><svg viewBox="0 0 40 20"><polygon points="20,1 32,10 20,19 8,10" class="k-gate"/></svg>automatic gate</li>
			<li><svg viewBox="0 0 40 20"><rect x="4" y="3" width="32" height="14" rx="7" class="k-cap"/></svg>Built-in Hold</li>
		</ul>
		<p class="hint">Hover or focus a step to see what it runs, enforces, fills and writes.</p>`;
}

function stepCard(step) {
	const lane = flight.plan.lanes.find((l) => l.id === step.lane);
	const kind = step.kind === "gate" ? "Automatic gate" : step.kind === "hold" ? "Built-in Hold" : "Step";
	const stage = step.stage
		? `<div class="kicker">Profile Stage ${esc(step.stage.number)} · ${esc(step.stage.name)}</div><p>${esc(step.stage.gate)}</p>${step.stage.onFailure && step.stage.onFailure !== "—" ? `<p class="hint">On failure: ${esc(step.stage.onFailure)}</p>` : ""}`
		: `<p class="hint">CAPCOM's step from AGENTS.md, outside the Profile's Stages.</p>`;
	return `<div class="kicker">${esc(lane?.label ?? step.lane)} · ${kind}</div><h2>${esc(step.label)}</h2>${stage}
		<div class="kicker">Runs</div>${listOr(step.runs.map((c) => `<code>${esc(c)}</code>`))}
		<div class="kicker">Enforces</div>${listOr(step.enforces.map((r) => `<div class="row"><b>${esc(r.title)}</b><small>${esc(r.enforcedBy)}</small><small><code>${esc(r.path)}</code></small></div>`))}
		<div class="kicker">Fills</div>${listOr(step.fills.map((t) => `<div class="row"><b>${esc(t.title)}</b><small><code>${esc(t.path)}</code></small></div>`))}
		<div class="kicker">Writes</div>${step.writes.length ? `<div class="chips">${step.writes.map((w) => `<code>${esc(w)}</code>`).join("")}</div>` : `<p class="hint">nothing</p>`}`;
}

function niceStep(span) {
	for (const step of [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 240, 480, 1440]) if (span / step <= 10) return step;
	return Math.ceil(span / 10 / 1440) * 1440;
}

const minutes = (m) => (m < 10 ? m.toFixed(1) : Math.round(m).toString());

function chipsHtml() {
	if (!flight.statuses.length) return `<span class="hint">No missions in Flight Records yet.</span>`;
	return flight.statuses.map((s) => {
		const tone = STAGE_TONE[s.stage];
		return `<button class="chip" data-mission="${esc(s.missionId)}" aria-pressed="${s.missionId === flight.mission}"><i style="background:${tone ? TONE[tone] : "var(--info)"}"></i>${esc(s.missionId)}${flight.sims.has(s.station) ? `<span class="mini">Sim</span>` : ""}</button>`;
	}).join("");
}

function renderLog() {
	const focused = document.activeElement?.closest?.("#log-chips .chip")?.dataset.mission;
	$("#log-chips").innerHTML = chipsHtml();
	$("#log-chips").querySelectorAll(".chip").forEach((b) => b.addEventListener("click", () => pickMission(b.dataset.mission)));
	if (focused !== undefined) $(`#log-chips .chip[data-mission="${CSS.escape(focused)}"]`)?.focus();
	const log = flight.log;
	$("#replay").disabled = !log || log.events.length === 0;
	if (!log) {
		$("#log-canvas").innerHTML = `<p class="${flight.logError ? "problem" : "hint"} pad">${esc(flight.logError || (flight.mission ? "Loading…" : "Pick a mission."))}</p>`;
		$("#log-card").innerHTML = `<div class="kicker">Flight Log</div><p class="hint">Each mission's recorded events, from the Mission Log and the runner's gate, review and land records.</p>`;
		return;
	}
	drawLog();
	$("#log-card").innerHTML = logCard(log);
}

function drawLog() {
	const log = flight.log;
	const lanes = lanesNow();
	const width = flight.plan ? planLayout(flight.plan).width : 1178;
	const height = TOP + lanes.length * LANE_H + 16;
	const x0 = LABEL_W + 36, x1 = width - 44;
	const span = Math.max(log.events.at(-1)?.minutes ?? 0, 1);
	const step = niceStep(span);
	const end = Math.ceil(span / step) * step;
	const xOf = (m) => x0 + (m / end) * (x1 - x0);
	const ticks = [];
	for (let m = 0; m <= end + 1e-9; m += step) ticks.push(`<line class="tick" x1="${xOf(m).toFixed(1)}" x2="${xOf(m).toFixed(1)}" y1="${TOP}" y2="${height - 16}"/><text class="tick-label" x="${xOf(m).toFixed(1)}" y="${TOP - 10}" text-anchor="middle">${step < 1 ? m.toFixed(2) : Math.round(m)}</text>`);
	const last = new Map();
	const points = log.events.map((e) => {
		const x = xOf(e.minutes);
		const prev = last.get(e.lane);
		const lift = prev && x - prev.x < 16 ? (prev.lift <= -32 ? 0 : prev.lift - 16) : 0;
		last.set(e.lane, { x, lift });
		return { x, y: laneMid(lanes, e.lane) + lift };
	});
	const upTo = flight.shown ?? log.events.length;
	const path = points.slice(0, upTo).map((p, i) => `${i ? "L" : "M"}${pt(p.x, p.y)}`).join(" ");
	const dots = log.events.slice(0, upTo).map((e, i) => `<circle class="dot ${e.tone}${i === upTo - 1 && flight.shown !== null ? " pop" : ""}" cx="${points[i].x.toFixed(1)}" cy="${points[i].y.toFixed(1)}" r="8" fill="${TONE[e.tone]}" data-i="${i}" tabindex="0" role="button" aria-label="${esc(`${e.title}, ${minutes(e.minutes)} minutes`)}"/>`).join("");
	$("#log-canvas").innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Flight Log for ${esc(log.missionId)}">${lanesSvg(lanes, width)}
		<text class="lane-sub" x="18" y="${TOP - 10}">minutes →</text>${ticks.join("")}
		<path class="trail" d="${path}"/>${dots}</svg><div class="tip" hidden></div>`;
	const tip = $("#log-canvas .tip");
	$("#log-canvas").querySelectorAll(".dot").forEach((dot) => {
		const show = () => showTip(tip, dot, log.events[Number(dot.dataset.i)]);
		dot.addEventListener("mouseenter", show);
		dot.addEventListener("focus", show);
		dot.addEventListener("mouseleave", () => (tip.hidden = true));
		dot.addEventListener("blur", () => (tip.hidden = true));
	});
}

const laneLabel = (id) => lanesNow().find((l) => l.id === id)?.label ?? id;
const clock = (at) => new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

function showTip(tip, dot, event) {
	const canvas = $("#log-canvas");
	const box = dot.getBoundingClientRect();
	const frame = canvas.getBoundingClientRect();
	tip.innerHTML = `<b>${esc(event.title)}</b><small>+${minutes(event.minutes)} min · ${esc(clock(event.at))} · ${esc(laneLabel(event.lane))}</small>${event.detail.map((d) => `<span>${esc(d)}</span>`).join("")}<small><code>${esc(event.source)}</code></small>`;
	tip.hidden = false;
	const left = box.left - frame.left + canvas.scrollLeft + box.width / 2;
	tip.style.left = `${Math.min(left, canvas.scrollLeft + canvas.clientWidth - tip.offsetWidth / 2 - 8)}px`;
	const below = box.bottom - frame.top + 10;
	tip.style.top = `${below + tip.offsetHeight > canvas.clientHeight ? box.top - frame.top - tip.offsetHeight - 10 : below}px`;
}

function logCard(log) {
	const tone = TONE[STAGE_TONE[log.stage]] ?? "var(--info)";
	return `<div class="kicker">Flight Log</div><h2>${esc(log.missionId)}</h2>
		<div class="tags"><span class="tag" style="background:${tone}">${esc(log.stage)}</span>${log.sim ? `<span class="tag" style="background:var(--info)">Sim</span>` : ""}</div>
		<table class="kv"><tr><td>Station</td><td>${esc(log.station)}</td></tr><tr><td>Outcome</td><td>${esc(log.outcome)}</td></tr><tr><td>Fix gate runs</td><td>${log.fixRuns}</td></tr><tr><td>Review rounds</td><td>${log.reviewRounds}</td></tr><tr><td>PR</td><td>${log.pullRequest === null ? "none" : `#${esc(log.pullRequest)}`}</td></tr></table>
		${log.problems.map((p) => `<p class="problem">${esc(p)}</p>`).join("")}
		<div class="kicker">Timeline</div>
		${log.events.length ? `<ol class="timeline">${log.events.map((e) => `<li class="${e.tone}"><time>+${minutes(e.minutes)} min · ${esc(laneLabel(e.lane))}</time><b>${esc(e.title)}</b>${e.detail[0] ? `<span>${esc(e.detail[0])}</span>` : ""}</li>`).join("")}</ol>` : `<p class="hint">No recorded events.</p>`}`;
}

function stopReplay() {
	clearInterval(flight.timer);
	flight.shown = null;
}

function replay() {
	if (!flight.log) return;
	stopReplay();
	if (still()) return drawLog();
	flight.shown = 0;
	drawLog();
	flight.timer = setInterval(() => {
		if (!flight.log || $("#flight-log").hidden) {
			stopReplay();
			if (flight.log) drawLog();
			return;
		}
		flight.shown += 1;
		if (flight.shown >= flight.log.events.length) stopReplay();
		drawLog();
	}, REPLAY_MS);
}

async function getJson(path) {
	const res = await fetch(path);
	const body = await res.json();
	if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
	return body;
}

async function loadPlan() {
	try {
		flight.plan = await getJson(`/api/flight-plan?profile=${encodeURIComponent(flight.profile)}`);
	} catch (error) {
		flight.planError = `Couldn't load the Flight Plan: ${error.message}`;
	}
	renderPlan();
	if (flight.log) drawLog();
}

async function loadLog() {
	const ticket = ++flight.ticket;
	try {
		const [statuses, stations] = await Promise.all([getJson("/api/status"), getJson("/api/stations")]);
		if (ticket !== flight.ticket) return;
		flight.statuses = statuses;
		flight.sims = new Set(stations.filter((s) => s.sim).map((s) => s.name));
		if (!statuses.some((s) => s.missionId === flight.mission)) flight.mission = statuses[0]?.missionId ?? null;
		const log = flight.mission ? await getJson(`/api/flight-log?mission=${encodeURIComponent(flight.mission)}`) : null;
		if (ticket !== flight.ticket) return;
		stopReplay();
		flight.log = log;
		flight.logError = "";
	} catch (error) {
		if (ticket !== flight.ticket) return;
		stopReplay();
		flight.log = null;
		flight.logError = `Couldn't load the Flight Log: ${error.message}`;
	}
	renderLog();
}

function pickMission(id) {
	stopReplay();
	flight.mission = id;
	flight.log = null;
	renderLog();
	loadLog();
}

$("#replay").addEventListener("click", replay);
document.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => {
	if (flight.shown === null) return;
	stopReplay();
	if (flight.log) drawLog();
}));
const events = new EventSource("/api/events");
events.addEventListener("status", () => loadLog());
events.addEventListener("change", () => loadPlan());
loadPlan().then(loadLog);
