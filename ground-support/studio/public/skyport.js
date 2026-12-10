import { attachStation, checkStation, commissionStation, CONFLICT, createItem, deleteItem, discardRefit, events, getRefit, iterateRefit, KIND_HINTS, KIND_NAMES, landRefit, launchCommissioning, launchMission, launchUpkeep, listQuestions, listRepos, messageCapcom, openRefitPr, readFile, saveFile, setProposalState, setRocketColor, showThread, showWorkflow, signalWorkflow, startRefit, undoRefit, verifyRefit } from "/items.js";
import { cards, esc, fly, hash, head, plural, sectorsOf, shipIcon } from "/skyport-core.js";

const $ = (q) => document.querySelector(q);
const root = $("#skyport"), sheet = $("#sky-sheet");
const when = (at) => new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const isHold = (m) => m.hold && !m.flight;
const failed = (what) => (error) => ({ ok: false, conflict: false, error: `${what}: ${error.message}` });

const state = { deck: null, view: null };
const ui = { details: {}, workflows: {}, checks: {}, threads: {}, drafts: {}, reasons: {}, signaling: {}, looks: {}, confirm: null, edit: null, refitBusy: false, refitErr: "" };
const data = { stations: [], home: null, statuses: [], commissioning: [], launches: [], proposals: [], questions: [], refit: { preview: false, safeMode: false, session: null, diff: null }, prefs: { rocketColors: [], rockets: {} }, loaded: false };
let map = null, mapActs = {}, demo = null;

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
const STYLES = { continents: ["round", 1.8], bands: ["none", 1.6], craters: ["none", 2.6], lava: ["crystal", 2.4], swirl: ["mushroom", 1.7], ice: ["pine", 2], dunes: ["cactus", 1.5] };
const SIM_PAL = ["#f1e2ff", "#a77ee8", "#5b3fa8"];
const RINGS = ["#ffe9a8", "#d9f0ff"];
const DEFAULT_ROCKET = "#ffd25e";

const STAGE_LABEL = {
	planning: "Planning",
	"awaiting-approval": "Pre-launch Hold",
	review: "Review",
	"awaiting-go": "Land Hold",
	hold: "Hold",
	"safe-mode": "Safe Mode",
	landed: "Landed",
	recovered: "Recovered",
	unreadable: "Records unreadable",
};

const statusOf = (id) => data.statuses.find((s) => s.missionId === id);
const entryOf = (id) => data.stations.find((s) => s.name === id);
const stagesOf = (s) => [...s.gates.map((g) => [g.title, g.kind]), ...(s.review === "none" ? [] : [["Review", "review"]]), ["Your Go", "go"]];
const refusedAt = (s) => stagesOf(s).find(([, key]) => s.pips[key] === "refused");
const colorOf = (id) => (Object.hasOwn(data.prefs.rockets, id) ? data.prefs.rockets[id] : data.prefs.rocketColors[hash(id) % data.prefs.rocketColors.length] ?? DEFAULT_ROCKET);

function elapsed(at, end) {
	if (!at) return "";
	const sec = Math.max(0, Math.round(((end ? Date.parse(end) : Date.now()) - Date.parse(at)) / 1000));
	if (!Number.isFinite(sec)) return "";
	return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`;
}
const NOISE = /^(status-|save-verdict|attach-crew|state-)/;

function stepLabel(name) {
	if (name === "dock") return "Docking worktree";
	if (name === "register-dock") return "Registering Dock";
	if (name === "crew-plan" || name === "crew-start") return "Crew planning";
	if (name === "attach-crew") return "Linking Crew";
	if (name === "pre-launch") return "Pre-launch Hold";
	if (name === "approve") return "Locking scope";
	if (name.startsWith("crew-reproduce")) return "Crew writing repro test";
	if (name.startsWith("submit-reproduce")) return "Runner verifying Reproduce";
	if (name.startsWith("crew-stage")) return "Crew building Stage";
	if (name.startsWith("submit-stage")) return "Runner verifying Stage";
	if (name.startsWith("crew-fix")) return "Crew implementing Fix";
	if (name.startsWith("submit-fix")) return "Runner verifying Fix";
	if (name.startsWith("crew-verify")) return "Crew implementing change";
	if (name.startsWith("submit-verify")) return "Runner verifying checks";
	if (name.startsWith("push-hold")) return "Push Hold";
	if (name.startsWith("push-pr")) return "Pushing & opening PR";
	if (name.startsWith("push")) return "Pushing & opening PR";
	if (name.startsWith("reviewer")) return "Reviewer inspecting diff";
	if (name.startsWith("record-review") || name.startsWith("save-verdict")) return "Recording review";
	if (name.startsWith("review-hold") || name.startsWith("review-error")) return "Review Hold";
	if (name.startsWith("land-auto") || name.startsWith("land-go")) return "Landing PR";
	if (name.startsWith("land-hold")) return "Land Hold";
	if (name.startsWith("report-") || name.startsWith("remove-project") || name.startsWith("recover")) return "Archiving & recovering";
	if (name.startsWith("status-")) return "Checking status";
	if (name === "inspect-initial") return "Checking Station";
	if (name === "prepare-worktree") return "Preparing upkeep worktree";
	if (name === "add-upkeep-project") return "Registering upkeep project";
	if (name.startsWith("crew-commission")) return "Crew building tooling";
	if (name.startsWith("commission-push-hold")) return "Push Hold";
	if (name.startsWith("commission-hold")) return "Commissioning Hold";
	if (name.startsWith("finish-commissioning")) return "Merging & commissioning";
	if (name === "direct-commission") return "Marking commissioned";
	if (name.startsWith("remove-upkeep-project") || name.startsWith("cleanup-")) return "Cleaning up worktree";
	return name;
}

function wfLive(s) {
	const wf = s.workflowRunId ? ui.workflows[s.workflowRunId] : null;
	if (!wf || wf.error || !wf.run) return null;
	const steps = wf.steps ?? [], running = steps.findLast((x) => /run|start/i.test(x.status)), age = running ? elapsed(running.startedAt) : "";
	const st = String(wf.run.status ?? ""), bad = /fail|error|pause|cancel/i.test(st), done = /complete|succe|done/i.test(st);
	const short = bad
		? `Workflow ${st}`
		: done
			? "Workflow completed"
			: running
				? `${stepLabel(running.name)}${age ? ` · ${age}` : ""}`
				: st === "waiting"
					? stepLabel(wf.run.detail ?? steps.at(-1)?.name ?? "Hold")
					: st;
	return { bad, done, short, detail: wf.run.detail };
}

function statusHtml(s, q) {
	const info = wfLive(s), fault = s.workflowRunId ? ui.workflows[s.workflowRunId]?.error : undefined;
	const tone = fault || info?.bad || s.stage === "safe-mode" || s.stage === "hold" || refusedAt(s) ? "bad" : q || s.needsYou ? "hold" : s.landed || s.stage === "landed" || s.stage === "recovered" ? "ok" : "now";
	const label = labelOf(s), note = fault || (info?.bad && info.detail) || s.detail;
	return `<span class="pill ${tone}"${q ? ` title="Asked ${esc(when(q.askedAt))}"` : ""}><i></i>${esc(label)}</span>${note && note !== label ? `<span class="note${tone === "bad" ? " bad" : ""}">${esc(note)}</span>` : ""}`;
}

function checksHtml(id) {
	const prog = ui.details[id]?.progress;
	if (!prog?.steps?.length) return "";
	const passed = prog.steps.filter((x) => x.status === "passed").length;
	return `<ul class="chk" aria-label="Live checks"><li class="sum">Checks ${passed}/${prog.steps.length}</li>${prog.steps.map((x) => `<li class="${x.status === "passed" ? "done" : x.status === "failed" ? "bad" : "now"}" title="${esc(x.status)}"><i></i>${esc(x.name)}<span>${esc(elapsed(x.startedAt, x.status === "running" ? undefined : x.endedAt))}</span></li>`).join("")}</ul>`;
}

function prHtml(s, q) {
	const held = q ? linksOf(q) : "";
	if (held || s.pullRequest === undefined) return held;
	const repo = ui.details[s.missionId]?.diff?.repository;
	return repo && !repo.startsWith("local/") ? `<a class="link" href="https://github.com/${esc(repo)}/pull/${esc(s.pullRequest)}" target="_blank" rel="noreferrer">PR #${esc(s.pullRequest)}</a>` : `<span>PR #${esc(s.pullRequest)}</span>`;
}

function labelOf(s) {
	const info = wfLive(s);
	if (info && !info.done && s.stage !== "recovered" && s.stage !== "landed") return info.short;
	if (STAGE_LABEL[s.stage]) return STAGE_LABEL[s.stage];
	const refused = refusedAt(s);
	if (refused) return `Turned back at ${refused[0]}`;
	if (s.stage === "push") return entryOf(s.station)?.sim ? "Finishing Sim" : "Push next";
	return s.gates.find((g) => g.kind === s.stage)?.title ?? s.stage;
}

function progressOf(s) {
	if (s.stage === "planning" || s.stage === "awaiting-approval") return 0;
	if (s.stage === "landed" || s.stage === "recovered") return 1;
	const stages = stagesOf(s), passed = stages.findLastIndex(([, key]) => s.pips[key] === "passed");
	const done = s.stage === "awaiting-go" ? stages.length - 1 : passed + 1;
	if (done === 0 && (s.stage === "hold" || s.stage === "safe-mode") && s.scopeLockId === undefined) return 0;
	return 0.91 + (0.04 * done) / Math.max(1, stages.length - 1) - (refusedAt(s) ? 0.008 : 0);
}

const holdKey = (q) => `${q.runId}:${q.name}`;
const commOf = (station) => data.commissioning.find((c) => c.station === station);
const commActive = (c) => Boolean(c && !["commissioned", "aborted", "blocked"].includes(c.phase));
const stationForHold = (q) => q.request.kind === "commission"
	? data.commissioning.find((c) => c.runId && c.runId === q.runId)?.station ?? data.stations.filter((s) => q.request.title.includes(s.name)).sort((a, b) => b.name.length - a.name.length)[0]?.name
	: undefined;
const commissionHoldFor = (station) => data.questions.find((q) => stationForHold(q) === station);
const statusForHold = (q) => q.request.kind === "commission" ? undefined : data.statuses.find((s) => s.workflowRunId && q.runId === s.workflowRunId) ?? data.statuses.filter((s) => q.request.title.includes(s.missionId)).sort((a, b) => b.missionId.length - a.missionId.length)[0];
const questionsFor = (id) => data.questions.filter((q) => statusForHold(q)?.missionId === id);

function askOf(s, q) {
	const kind = q?.request.kind ?? { "awaiting-approval": "pre-launch", "awaiting-go": "land", "safe-mode": "safe-mode" }[s.stage];
	return { "pre-launch": "Ready to launch?", land: "Clear to land?", "safe-mode": "Safe Mode" }[kind] ?? "Holding for you";
}

const rockets = new Map();
function syncMissions() {
	const seen = new Set();
	for (const s of data.statuses) {
		const prev = rockets.get(s.missionId), gone = s.stage === "recovered" || s.stage === "unreadable";
		if (!entryOf(s.station) || (gone && !(prev && s.landed))) continue;
		seen.add(s.missionId);
		const p = progressOf(s), landed = p === 1, q = questionsFor(s.missionId)[0];
		const m = prev ?? { id: s.missionId, station: s.station, hue: hash(s.missionId) % 97, p, landed, flight: null, ...(data.loaded ? { born: performance.now() } : {}) };
		const held = m.hold;
		if (prev && (prev.p !== p || prev.landed !== landed)) {
			const kind = fly(m, p, landed);
			if (kind === "launch") liveToast(`${m.id} is lifting off`, m.id, "Follow");
			if (kind === "land") liveToast(`${m.id} is landing`, m.id, "Follow");
		}
		const wf = wfLive(s);
		Object.assign(m, { color: colorOf(m.id), label: labelOf(s), ask: askOf(s, q), hold: !landed && (s.needsYou || Boolean(q)), stalled: s.stage === "hold" || s.stage === "safe-mode" || Boolean(wf?.bad) });
		rockets.set(m.id, m);
		if (data.loaded && m.hold && !held) liveToast(`${m.id} needs you`, m.id);
	}
	for (const id of rockets.keys()) if (!seen.has(id)) rockets.delete(id);
}
const liveToast = (...args) => { if (state.deck === live) toast(...args); };

function lookOf(entry) {
	const h = hash(entry.name), chosen = entry.skyport ?? {};
	return {
		style: Object.hasOwn(STYLES, chosen.style ?? "") ? chosen.style : DESIGNS[h % DESIGNS.length].style,
		palette: Number.isInteger(chosen.palette) && DESIGNS[chosen.palette] ? chosen.palette : h % DESIGNS.length,
		ring: typeof chosen.ring === "boolean" ? chosen.ring : (h >>> 8) % 3 === 0,
		moon: typeof chosen.moon === "boolean" ? chosen.moon : (h >>> 16) % 3 === 0,
	};
}
const draftLook = (entry) => ui.looks[entry.name]?.look ?? lookOf(entry);

function blend(a, b, t) {
	const n = (c, i) => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
	return `#${[0, 1, 2].map((i) => Math.round(n(a, i) + (n(b, i) - n(a, i)) * t).toString(16).padStart(2, "0")).join("")}`;
}

const landedAt = (name) => data.statuses.filter((s) => s.station === name && s.landed);

function worldOf(s) {
	const entry = entryOf(s.id), look = draftLook(entry), style = entry.sim ? "craters" : look.style;
	const [light, mid, deep] = entry.sim ? SIM_PAL : DESIGNS[look.palette].pal, dark = blend(deep, mid, 0.35), [flora, freq] = STYLES[style];
	const colors = style === "lava" ? [dark, "#ffa63d", mid] : style === "ice" ? [light, mid, "#ffffff"] : [mid, dark, light];
	const band = { bands: [mid, dark, light], swirl: [mid, light, "#ffffff"], dunes: [mid, light, blend(mid, deep, 0.3)] }[style];
	const list = ui.checks[s.id]?.list, landed = landedAt(s.id);
	return {
		look: [...colors, flora, freq],
		art: entry.sim ? { sim: true } : { ...(look.ring ? { ring: RINGS[(hash(s.id) >>> 12) % RINGS.length] } : {}), ...(look.moon ? { moons: 1 } : {}), ...(band ? { band } : {}), ...(style === "ice" ? { caps: true } : {}) },
		r: 2.1 + Math.min(0.4, landed.length * 0.05),
		site: !entry.commissioned,
		prog: entry.commissioned ? 1 : list?.length ? (0.9 * list.filter((c) => c.ok).length) / list.length : 0.15,
		busy: Boolean(ui.checks[s.id]?.running || (!entry.commissioned && commActive(commOf(s.id)))),
		sim: entry.sim,
		flags: Math.min(3, landed.filter((x) => !rockets.has(x.missionId)).length),
		seed: hash(s.id) % 40,
	};
}

function mdInline(text) {
	return esc(text)
		.replace(/`([^`]+)`/g, "<code>$1</code>")
		.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
		.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
}

function markdown(src) {
	const out = [], lines = src.replace(/\r/g, "").split("\n");
	let list = null, para = [];
	const flush = () => {
		if (para.length) out.push(`<p>${mdInline(para.join(" "))}</p>`);
		if (list) out.push(`<${list.tag}>${list.items.map((x) => `<li>${mdInline(x)}</li>`).join("")}</${list.tag}>`);
		para = [];
		list = null;
	};
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i], fence = /^\s*(`{3,}|~{3,})/.exec(line), heading = /^#{1,6}\s+(.*)/.exec(line), item = /^\s*(?:([-*+])|\d+[.)])\s+(.*)/.exec(line);
		if (fence) {
			flush();
			const body = [];
			while (++i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i]);
			out.push(`<pre class="term">${esc(body.join("\n"))}</pre>`);
		} else if (heading) {
			flush();
			out.push(`<h3>${mdInline(heading[1])}</h3>`);
		} else if (/^\s*\|.*\|\s*$/.test(line)) {
			flush();
			const rows = [];
			for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) if (!/^[\s|:-]+$/.test(lines[i])) rows.push(lines[i].trim().slice(1, -1).split("|"));
			i--;
			out.push(`<table>${rows.map((r, n) => `<tr>${r.map((c) => `<${n ? "td" : "th"}>${mdInline(c.trim())}</${n ? "td" : "th"}>`).join("")}</tr>`).join("")}</table>`);
		} else if (item) {
			const tag = item[1] ? "ul" : "ol";
			if (para.length || (list && list.tag !== tag)) flush();
			(list ??= { tag, items: [] }).items.push(item[2]);
		} else if (!line.trim()) flush();
		else if (list && /^\s/.test(line)) list.items[list.items.length - 1] += ` ${line.trim()}`;
		else {
			if (list) flush();
			para.push(line.trim());
		}
	}
	flush();
	return `<div class="md">${out.join("")}</div>`;
}

function patchLinesHtml(patch) {
	if (!patch) return `<span class="dim">No text diff available.</span>`;
	return patch.split(/\r?\n/).map((line) => {
		const cls = line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : line.startsWith("@@") ? "dim" : "";
		return `<span class="diff-line${cls ? ` ${cls}` : ""}">${esc(line)}</span>`;
	}).join("");
}

function diffHtml(diff) {
	if (!diff) return "";
	const totalAdd = diff.files.reduce((n, f) => n + f.additions, 0);
	const totalDel = diff.files.reduce((n, f) => n + f.deletions, 0);
	const commits = diff.commits.length
		? `<section><h3>Commits (${diff.commits.length})</h3><ul class="feed two-col">${diff.commits.map((c) => `<li><b><code>${esc(c.sha.slice(0, 7))}</code></b><span>${esc(c.subject)}</span></li>`).join("")}</ul></section>`
		: "";
	const files = diff.files.length
		? `<section><h3>Changed files (${diff.files.length}) <small><em class="plus">+${totalAdd}</em> <em class="minus">−${totalDel}</em></small></h3><div class="diff-list">${diff.files.map((f) => `<figure class="code"><figcaption><b>${esc(f.path)}</b><span><em class="plus">+${f.additions}</em> <em class="minus">−${f.deletions}</em></span></figcaption><pre>${patchLinesHtml(f.patch)}</pre></figure>`).join("")}${diff.truncated ? `<p class="hint2">Diff truncated to 64 KB. The PR has the rest.</p>` : ""}</div></section>`
		: "";
	return `<div class="stack diff-view">${commits}${files}</div>`;
}

function verdictHtml(doc) {
	let v;
	try {
		v = JSON.parse(doc.content);
	} catch {
		return `<pre class="term">${esc(doc.content)}</pre>`;
	}
	const ok = v.verdict === "approve", blocking = v.blocking ?? [], other = v.nonBlocking ?? [];
	const list = (cls, title, items) => (items.length ? `<section class="finds${cls}"><h3>${title} <small>${items.length}</small></h3><ul>${items.map((f) => `<li>${f.file ? `<code>${esc(f.file)}</code> ` : ""}${mdInline(f.summary)}</li>`).join("")}</ul></section>` : "");
	return `<div class="vb${ok ? "" : " bad"}"><b>${ok ? "Approved" : "Changes requested"}</b><span>Reviewed <code>${esc(String(v.sha).slice(0, 7))}</code></span><span>${blocking.length + other.length ? `${blocking.length} blocking · ${other.length} not blocking` : "No findings"}</span></div>${list(" bad", "Blocking", blocking)}${list("", "Not blocking", other)}`;
}

function sortedDocs(id) {
	const docs = ui.details[id]?.docs ?? [], land = questionsFor(id)[0]?.request.kind === "land" || ["awaiting-go", "landed", "recovered"].includes(statusOf(id)?.stage);
	const order = land ? ["review-verdict", "mission-report", "pre-launch-packet", "brief"] : ["pre-launch-packet", "brief", "review-verdict", "mission-report"];
	return [...docs].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

const mini = (items, empty = "None") => (items.length ? items.map((t) => `<code>${esc(t)}</code>`).join(" ") : empty);
const fact = (label, body) => `<p class="facts2"><b>${label}</b><span>${body}</span></p>`;
const row = (act, id, label, side) => `<button type="button" class="m-row" data-act="${act}" data-id="${esc(id)}"><b>${esc(label)}</b><span>${esc(side)}</span></button>`;
const missionRow = (m) => `<button type="button" class="m-row${isHold(m) ? " hold" : ""}" data-act="mission" data-id="${esc(m.id)}">${shipIcon(m.color)}<b>${esc(m.id)}</b><span>${esc(isHold(m) ? m.ask : m.label)}</span></button>`;
const tabsHtml = (tabs, on, act) => `<div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" aria-selected="${k === on}" data-act="${act}" data-id="${esc(k)}">${esc(l)}</button>`).join("")}</div>`;

function rail(s) {
	const cls = { passed: "done", current: "now", hold: "hold", refused: "bad" };
	return `<ol class="rail" aria-label="Progress">${stagesOf(s).map(([title, key]) => `<li class="${cls[s.pips[key]] ?? ""}" title="${esc(title)}: ${esc(s.pips[key] ?? "pending")}">${esc(title)}</li>`).join("")}</ol>`;
}

function choicesOf(q) {
	const details = new Map((q.request.choiceDetails ?? []).map((d) => [d.value, d]));
	return (q.request.choices ?? []).map((c) => {
		const raw = typeof c === "string" ? { value: c } : c;
		return { value: raw.value, label: raw.label ?? raw.value, requireReason: Boolean(raw.requireReason || details.get(raw.value)?.requireReason) };
	});
}

function holdButtons(q, view) {
	const key = holdKey(q), choices = choicesOf(q), off = ui.signaling[key] ? " disabled" : "", picked = view.note?.key === key && choices.find((c) => c.value === view.note.choice);
	if (picked) {
		return `<input data-reason="${esc(key)}" value="${esc(ui.reasons[key] ?? "")}" aria-label="Reason" placeholder="${picked.requireReason ? "What should change?" : "Reason, if you have one"}" autocomplete="off"><button type="button" class="btn no" data-act="signal" data-id="${esc(key)}" data-choice="${esc(picked.value)}"${off}>${esc(picked.label)}</button><button type="button" class="btn ghost" data-act="hold-note">Cancel</button>`;
	}
	return choices.map((c, i) => `<button type="button" class="btn ${i ? "no" : "go"}" data-act="${c.requireReason || c.value === "Abort" ? "hold-note" : "signal"}" data-id="${esc(key)}" data-choice="${esc(c.value)}"${off}>${esc(c.label)}</button>`).join("");
}

const linksOf = (q) => (q.request.links ?? []).filter((l) => /^https?:/.test(l.url)).map((l) => `<a class="link" href="${esc(l.url)}" target="_blank" rel="noreferrer">${esc(l.label)}</a>`).join(" ");

function stepper(id) {
	const h = live.missions.filter(isHold), i = h.findIndex((m) => m.id === id);
	return i >= 0 && h.length > 1 ? `<span class="step"><button type="button" data-act="hold-step" data-id="-1" aria-label="Previous Hold">‹</button>Hold ${i + 1} of ${h.length}<button type="button" data-act="hold-step" data-id="1" aria-label="Next Hold">›</button></span>` : "";
}

function workflowHtml(s) {
	if (!s.workflowRunId) return "<p>No workflow is attached.</p>";
	const wf = ui.workflows[s.workflowRunId];
	if (!wf) return `<p>Loading workflow <code>${esc(s.workflowRunId.slice(0, 12))}</code>…</p>`;
	if (wf.error) return `<p class="problem">${esc(wf.error)}</p>`;
	return `<p class="hint2"><b>${esc(wf.run.status)}</b> <code>${esc(wf.run.runId.slice(0, 12))}</code> ${esc(wf.run.title)}</p><ol class="steps wf">${wf.steps.filter((x) => !NOISE.test(x.name)).map((x) => {
		const now = /run|wait|start/i.test(x.status), time = elapsed(x.startedAt, now ? undefined : x.endedAt);
		return `<li class="${/complete|succe|done/i.test(x.status) ? "done" : /fail|error|cancel/i.test(x.status) ? "bad" : now ? "now" : ""}" title="${esc(x.name)}"><b>${esc(stepLabel(x.name))}</b><span>${esc(x.status)}${time ? ` · ${esc(time)}` : ""}${x.threadId ? ` · thread <code>${esc(x.threadId.slice(0, 12))}</code>` : ""}</span></li>`;
	}).join("")}</ol>`;
}

function attemptsHtml(id) {
	const attempts = ui.details[id]?.attempts ?? [];
	if (!attempts.length) return "";
	return `<section><h3>Gate attempts</h3><ul class="props">${[...attempts].reverse().map((a) => `<li class="prop"><p><b>${esc(a.gate)}</b> <span>${esc(a.verdict)}${a.charged ? " (charged)" : ""} · ${esc(when(a.at))} · <code>${esc(a.head.slice(0, 7))}</code></span></p>${a.reasons.length ? `<ul class="files">${a.reasons.map((r) => `<li class="problem">${esc(r)}</li>`).join("")}</ul>` : ""}${a.steps.length ? `<ul class="wf-mini">${a.steps.map((st) => `<li class="${st.outcome === st.expected ? "done" : "bad"}"><b>${esc(st.name)}</b><span>${esc(st.outcome)}</span></li>`).join("")}</ul>` : ""}</li>`).join("")}</ul></section>`;
}

function progressHtml(s) {
	const cls = { passed: "done", current: "now", hold: "now hold", refused: "bad" }, b = s.budget, threads = Object.entries(s.threads ?? {}), last = s.lastAttempt, color = colorOf(s.missionId);
	const facts = [s.scopeLockId !== undefined ? `Scope Lock ${s.scopeLockId}` : "", s.pullRequest !== undefined ? `PR #${s.pullRequest}` : "", s.head ? `head ${s.head.slice(0, 7)}` : "", s.landed ? `merged as ${s.landed.mergedSha.slice(0, 7)} by ${s.landed.mergedBy}` : ""].filter(Boolean);
	return `<div class="review"><div class="col-a"><section><h3>Stages</h3><ol class="steps">${stagesOf(s).map(([t, key]) => `<li class="${cls[s.pips[key]] ?? ""}"><b>${esc(t)}</b><span>${esc(s.pips[key] ?? "pending")}</span></li>`).join("")}</ol></section><section><h3>Workflow</h3>${workflowHtml(s)}</section>${attemptsHtml(s.missionId)}</div><div class="col-b">
		<section><h3>Budgets</h3><ul class="checks"><li>Charged<span>${b.charged} of ${b.retryBudget}</span></li><li>Attempts<span>${b.attempts} of ${b.ceiling}</span></li><li>Review rounds<span>${b.reviewRounds} of ${b.reviewLimit}</span></li></ul></section>
		${s.holds ? `<section><h3>Policy</h3><ul class="checks"><li>Profile<span>${esc(s.profile)}</span></li><li>Review<span>${esc(s.review ?? "single")}</span></li><li>Pre-launch<span>${esc(s.holds.preLaunch)}</span></li><li>Land<span>${esc(s.holds.land)}</span></li></ul></section>` : ""}
		${last ? `<section><h3>Last attempt</h3><p>${esc(last.gate)} ${esc(last.verdict)}, ${esc(when(last.at))}</p>${last.reasons.length ? `<ul class="files">${last.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}</section>` : ""}
		${facts.length ? `<section><h3>Records</h3>${facts.map((f) => `<p>${esc(f)}</p>`).join("")}</section>` : ""}
		${threads.length ? `<section><h3>Role Threads</h3><ul class="files">${threads.map(([role, id]) => `<li><b>${esc(role)}</b><code>${esc(id)}</code></li>`).join("")}</ul></section>` : ""}
		${rockets.has(s.missionId) ? `<section><h3>Rocket color</h3><div class="sw" role="group" aria-label="Rocket color">${data.prefs.rocketColors.map((c) => `<button type="button" data-act="color" data-id="${esc(s.missionId)}" data-color="${esc(c)}" aria-pressed="${c === color}" aria-label="Rocket color ${esc(c)}"><i style="background:${esc(c)}"></i></button>`).join("")}</div></section>` : ""}
	</div></div>`;
}

function logHtml(id) {
	const d = ui.details[id];
	if (!d) return "<p>Loading the Mission Log…</p>";
	if (d.logProblem) return `<p class="problem">${esc(d.logProblem)}</p>`;
	return d.log.length ? `<ul class="log">${[...d.log].reverse().map((e) => `<li><time>${esc(when(e.at))}</time><b>${esc(e.kind)}</b><span>${esc(e.summary)}</span></li>`).join("")}</ul>` : "<p>No entries yet.</p>";
}

function kitHtml(kit) {
	if (!kit) return "<p>No Kit Manifest is recorded.</p>";
	const group = (title, items) => `<section><h3>${title} <small>${items.length}</small></h3><p class="codes">${mini(items)}</p></section>`;
	return `<div class="stack"><section><ul class="checks"><li>Harness<span>${esc(kit.harness)}</span></li><li>Profile<span>${esc(kit.profile)}</span></li><li>Procedure<span>${esc(kit.procedure)}</span></li></ul></section>${group("Flight Rules", kit.flightRules)}${group("Principles", kit.principles)}${kit.roles?.length ? group("Roles", kit.roles) : ""}${group("Station skills", kit.stationSkills)}</div>`;
}

function holdAlertHtml(q) {
	const t = String(q?.request?.title ?? "").trim();
	if (!t || (!t.includes("\n") && !/(refused|failed|safe mode|blocked|policy|disagree|error)/i.test(t))) return "";
	return `<p class="hold-alert">${esc(t)}</p>`;
}

function missionBody(view, s, q) {
	const docs = sortedDocs(view.id), diff = ui.details[view.id]?.diff;
	const hasReview = docs.some((d) => d.id === "review-verdict");
	const landFirst = Boolean(diff && !hasReview && (q?.request.kind === "land" || ["awaiting-go", "landed", "recovered"].includes(s.stage)));
	const tabs = [
		...(landFirst ? [["diff", "Changes"]] : []),
		...docs.map((d) => [`doc:${d.id}`, d.title]),
		...(diff && !hasReview && !landFirst ? [["diff", "Changes"]] : []),
		["steps", "Progress"],
		["log", "Mission Log"],
		["kit", "Kit Manifest"],
	];
	if (!tabs.some(([k]) => k === view.tab)) view.tab = landFirst ? "diff" : q && docs.length ? tabs[0][0] : q && diff ? "diff" : "steps";
	const doc = docs.find((d) => `doc:${d.id}` === view.tab);
	const body = doc
		? doc.id === "review-verdict" ? `${verdictHtml(doc)}${diffHtml(diff)}` : markdown(doc.content)
		: view.tab === "diff" ? diffHtml(diff)
		: view.tab === "log" ? logHtml(view.id)
		: view.tab === "kit" ? kitHtml(s.kit)
		: progressHtml(s);
	return { tabs, body };
}

const HOME_SECTIONS = [["rule", "Flight Rules", "rules"], ["principle", "Principles", "principles"], ["profile", "Profiles", "profiles"], ["procedure", "Procedures", "procedures"], ["template", "Templates", "templates"]];
const DECISIONS = [["accepted", "Accept"], ["dismissed", "Dismiss"], ["done", "Done"], ["open", "Reopen"]];
const upkeepable = (p) => p.kind === "station-module" && p.state === "accepted" && entryOf(p.station)?.commissioned && !entryOf(p.station).sim;
const proposalItem = (p) => `<li class="prop"><p>${esc(p.text)}</p><p class="hint2"><code>${esc(p.missionId)}</code> ${esc(p.state)}</p><div class="sm">${upkeepable(p) ? `<button type="button" class="primary" data-act="upkeep" data-id="${esc(p.id)}">Launch upkeep</button>` : ""}${DECISIONS.filter(([st]) => st !== p.state).map(([st, label]) => `<button type="button" data-act="decide" data-id="${esc(p.id)}" data-state="${st}">${label}</button>`).join("")}</div></li>`;

function proposalsHtml(items, view) {
	const open = items.filter((p) => p.state === "open" || p.state === "accepted"), closed = items.filter((p) => !open.includes(p));
	return `${open.length ? `<ul class="props">${open.map(proposalItem).join("")}</ul>` : `<p class="txt">Nothing is waiting.</p>`}${closed.length ? `<button type="button" class="link hint" data-act="closed">${view.closed ? "Hide" : "Show"} ${closed.length} dismissed or done</button>${view.closed ? `<ul class="props">${closed.map(proposalItem).join("")}</ul>` : ""}` : ""}`;
}

function homeItem(kind, it) {
	if (ui.confirm === it.id) {
		return `<li><b>Move ${esc(it.title)} to the trash?</b><span>It goes to <code>ground-support/studio/.trash/</code>. Lines that refer to it stay as they are.</span><div class="sm"><button type="button" class="danger" data-act="trash" data-id="${esc(it.id)}">Move to trash</button><button type="button" data-act="confirm" data-id="">Keep</button></div></li>`;
	}
	return `<li><b>${esc(it.title)}</b><span>${esc(it.path ?? "")}</span><div class="sm">${it.path ? `<button type="button" data-act="edit" data-id="${esc(it.path)}" data-label="${esc(it.title)}" data-kind="${kind}">Edit</button>` : ""}<button type="button" data-act="docs" data-id="${esc(it.id)}">Docs</button><button type="button" data-act="confirm" data-id="${esc(it.id)}">Delete</button></div></li>`;
}

function homeBody(view) {
	const home = data.home, samples = data.proposals.filter((p) => p.kind === "sample-return"), openSamples = samples.filter((p) => p.state === "open").length;
	const tabs = [["roster", "Crew Roster"], ...HOME_SECTIONS.map(([k, t]) => [k, t]), ["samples", `Sample Returns${openSamples ? ` (${openSamples})` : ""}`]];
	if (!tabs.some(([k]) => k === view.tab)) view.tab = "roster";
	const section = HOME_SECTIONS.find(([k]) => k === view.tab);
	const body = !home ? "<p>Loading…</p>"
		: section ? `<button type="button" class="btn primary" data-act="new" data-id="${section[0]}">+ New ${esc(KIND_NAMES[section[0]])}</button><ul class="items">${home[section[2]].map((it) => homeItem(section[0], it)).join("")}</ul>`
		: view.tab === "samples" ? proposalsHtml(samples, view)
		: `<ul class="triples">${home.roster.map((r) => `<li><b>${esc(r.label)}</b><em>${esc(r.model)}</em><span>${esc([r.provider, r.harness].join(", "))}</span></li>`).join("")}</ul>`;
	return { tabs, body };
}

function editCard() {
	const e = ui.edit;
	if (!e) return "";
	const a = head(esc(e.label), `<b>${esc(e.kind)}</b><code>${esc(e.path)}</code>`);
	const b = `${e.error ? `<p class="problem">${esc(e.error)}</p>` : ""}${e.conflict ? `<p>Your edits are still here and nothing was written. Reload to start again from what is on disk now. <button type="button" class="link" data-act="edit-reload">Reload from disk</button></p>` : ""}<textarea data-source spellcheck="false" aria-label="${esc(e.path)}"></textarea>`;
	return `<div class="card a">${a}</div><div class="card b edit">${b}</div><div class="card c end"><button type="button" class="btn ghost" data-act="edit-cancel">Cancel</button><button type="button" class="btn go" data-act="edit-save">Save</button></div>`;
}

function commWorkflowPanel(st) {
	const comm = commOf(st.name), q = commissionHoldFor(st.name);
	if (!comm && !q) return "";
	if (st.commissioned && !q && !commActive(comm)) return "";
	const wf = comm?.runId ? ui.workflows[comm.runId] : null;
	const steps = (wf?.steps ?? []).filter((x) => !NOISE.test(x.name));
	const running = steps.findLast((x) => /run|start/i.test(x.status));
	const age = running ? elapsed(running.startedAt) : comm?.updatedAt && commActive(comm) ? elapsed(comm.updatedAt) : "";
	const tone = q ? "hold" : comm?.phase === "blocked" || comm?.phase === "aborted" || /fail|error|cancel/i.test(String(wf?.run?.status ?? "")) ? "bad" : comm?.phase === "commissioned" ? "ok" : "now";
	const headline = q
		? q.request.title
		: running
			? `${stepLabel(running.name)}${age ? ` · ${age}` : ""}`
			: comm?.detail || "Commissioning workflow running";
	const prLink = comm?.prUrl
		? `<a class="link" href="${esc(comm.prUrl)}" target="_blank" rel="noreferrer">PR #${esc(comm.prNumber)} ↗</a>`
		: q ? linksOf(q) : "";
	const miniSteps = steps.length && !q
		? `<ul class="wf-mini">${steps.slice(-5).map((x) => {
			const now = /run|wait|start/i.test(x.status), time = elapsed(x.startedAt, now ? undefined : x.endedAt);
			const cls = /complete|succe|done/i.test(x.status) ? "done" : /fail|error|cancel/i.test(x.status) ? "bad" : now ? "now" : "";
			return `<li class="${cls}"><b>${esc(stepLabel(x.name))}</b><span>${esc(time || x.status)}</span></li>`;
		}).join("")}</ul>`
		: "";
	const commits = comm?.commits?.length
		? `<section><h3>Upkeep commits (${comm.commits.length})</h3><ul class="feed two-col">${comm.commits.map((c) => `<li><b><code>${esc(c.sha)}</code></b><span>${esc(c.subject)}</span></li>`).join("")}</ul></section>`
		: "";
	const catalog = comm?.catalog
		? `<section><h3>Catalog updates</h3>${fact("Checks", comm.catalog.checks.length ? comm.catalog.checks.map((x) => `<code>${esc(x.name)}${x.cases?.length ? "*" : ""}</code>`).join(" ") : "None")}${fact("Test paths", mini(comm.catalog.testPaths))}${fact("Setup", mini(comm.catalog.setup.map((x) => x.name)))}${fact("Env", mini(comm.catalog.env))}<p class="hint2">Your existing Station settings and planet design are preserved automatically.</p></section>`
		: "";
	const protection = comm?.requiredChecks?.length || comm?.baseBranch
		? `<section><h3>Branch protection on <code>${esc(comm.baseBranch ?? "base")}</code></h3><p class="hint2">Requires pull requests (0 approvals), includes administrators${comm.requiredChecks?.length ? `, and requires checks: ${comm.requiredChecks.map((x) => `<code>${esc(x)}</code>`).join(", ")}` : ""}.</p></section>`
		: "";
	const report = comm?.reportMarkdown
		? `<details class="comm-report"><summary>Crew report &amp; proof</summary>${markdown(comm.reportMarkdown)}</details>`
		: "";
	return `<div class="wf-live ${tone}"><div class="wf-head"><i></i><b>${esc(headline)}</b>${prLink}</div>${comm?.error ? `<p class="problem">${esc(comm.error)}</p>` : ""}${comm?.summary ? `<p class="hint2">${esc(comm.summary)}</p>` : ""}${miniSteps}</div>${commits || catalog || protection || report ? `<div class="stack comm-stack">${commits}${catalog}${protection}${report}</div>` : ""}`;
}

function commissioningHtml(st) {
	const c = ui.checks[st.name] ?? {}, comm = commOf(st.name), q = commissionHoldFor(st.name), active = commActive(comm) || Boolean(q), off = c.running ? " disabled" : "";
	const list = c.list ?? comm?.checklist;
	return `${commWorkflowPanel(st)}<p class="txt">${st.commissioned ? `Commissioned${st.commissionedOn ? ` on ${esc(st.commissionedOn)}` : ""}. Rechecking changes nothing.` : "Every check runs against the clone and GitHub. Commission only works when all of them pass."}</p>
		${c.running ? `<p class="hint2">Running the checks…</p>` : ""}${c.error ? `<p class="problem">${esc(c.error)}</p>` : ""}${c.refusal ? `<p class="problem">Commission refused. ${esc(c.refusal)}</p>` : ""}
		${list ? `<ul class="checklist full">${list.map((x) => `<li class="${x.ok ? "ok" : "no"}"><b>${esc(x.label)}</b><span>${esc(x.detail)}${x.ok ? "" : `<em>Fix: ${esc(x.fix)}</em>`}</span></li>`).join("")}</ul>` : ""}
		<div class="sm"><button type="button" data-act="recheck" data-id="${esc(st.name)}"${off}>${list ? "Recheck" : "Run the checks"}</button>${st.commissioned ? "" : `<button type="button" class="primary" data-act="commission" data-id="${esc(st.name)}"${off}>Commission</button>`}${st.commissioned || st.sim ? "" : `<button type="button" data-act="capcom-commission" data-id="${esc(st.name)}"${off || (active ? " disabled" : "")}>${active ? "Commissioning in progress" : "Commission with workflow"}</button>`}</div>`;
}

function designHtml(st) {
	const look = draftLook(st), d = ui.looks[st.name];
	return `<form data-form="design" data-station="${esc(st.name)}"><label class="fld"><b>Surface</b><select name="surface">${Object.keys(STYLES).map((s) => `<option${s === look.style ? " selected" : ""}>${s}</option>`).join("")}</select></label>
		<fieldset class="sw"><legend>Palette</legend>${DESIGNS.map(({ pal }, j) => `<label title="Palette ${j + 1}"><input type="radio" name="palette" value="${j}"${j === look.palette ? " checked" : ""} aria-label="Palette ${j + 1}"><i style="background:radial-gradient(circle at 32% 28%, ${pal[0]}, ${pal[1]} 45%, ${pal[2]})"></i></label>`).join("")}</fieldset>
		<div class="ticks"><label><input type="checkbox" name="ring"${look.ring ? " checked" : ""}> Ring</label><label><input type="checkbox" name="moon"${look.moon ? " checked" : ""}> Moon</label></div>
		<p class="hint2">The planet changes as you choose${st.commissioned ? "" : ", though most of it stays hidden until it's commissioned"}. Saved as <code>skyport</code> in the Catalog entry.</p><p class="problem">${esc(d?.error ?? "")}</p>
		<div class="sm"><button class="primary" data-save${d && !d.saving ? "" : " disabled"}>Save design</button><button type="button" data-act="design-undo" data-id="${esc(st.name)}"${d ? "" : " hidden"}>Back to saved</button></div></form>`;
}

const HOLD_OPTIONS = [["", "Profile default"], ["always", "Always ask"], ["auto-if-low-risk", "Auto if low risk"], ["never", "Never ask"]].map(([v, l]) => `<option value="${v}">${l}</option>`).join("");

const dockedFor = (launch) => data.statuses.find((s) => s.threads?.capcom === launch.threadId || (launch.missionId && s.missionId === launch.missionId));

function pendingLaunches() {
	const cutoff = Date.now() - 15 * 60 * 1000;
	return data.launches.filter((l) => {
		if (dockedFor(l)) return false;
		const st = ui.threads[l.threadId]?.view?.status;
		if (st === "running") return true;
		if (st === "completed" || st === "failed" || st === "cancelled") return false;
		return Date.parse(l.at) >= cutoff;
	});
}

function threadHtml(launch) {
	const t = ui.threads[launch.threadId] ?? {}, docked = dockedFor(launch), st = t.view?.status;
	const badge = docked
		? `<div class="wf-live ok"><span class="wf-head"><i></i><b>Docked as ${esc(docked.missionId)}</b></span></div>`
		: st === "running" || (!st && Date.parse(launch.at) >= Date.now() - 15 * 60 * 1000)
			? `<div class="wf-live now"><span class="wf-head"><i></i><b>CAPCOM ${esc(st === "running" ? "briefing" : "starting")} · ${esc(elapsed(launch.at) || "now")}</b></span></div>`
			: st && /fail|error|cancel/i.test(st)
				? `<div class="wf-live bad"><span class="wf-head"><i></i><b>CAPCOM ${esc(st)}</b></span></div>`
				: "";
	const said = !t.view ? "" : t.view.text !== undefined ? `<p class="said">${esc(t.view.text)}</p>` : `${t.view.latest ? `<p class="said"><b>${esc(t.view.latest.role)}:</b> ${esc(t.view.latest.text)}</p>` : `<p class="hint2">${esc(st ?? "Starting…")}</p>`}`;
	return `<li class="prop"><p><b>${esc(launch.title)}</b></p><p class="hint2">${esc(launch.station)}, ${esc(when(launch.at))}${docked ? ` · ${esc(labelOf(docked))}` : ""}</p>${badge}${said}${t.error ? `<p class="problem">${esc(t.error)}</p>` : ""}<form class="msg" data-form="capcom" data-thread="${esc(launch.threadId)}"><input name="text" value="${esc(ui.drafts[launch.threadId] ?? "")}" data-draft="${esc(launch.threadId)}" aria-label="Message CAPCOM" placeholder="Message CAPCOM" autocomplete="off"><button class="btn no"${t.sending ? " disabled" : ""}>Send</button></form><div class="sm"><button type="button" data-act="thread" data-id="${esc(launch.threadId)}"${t.loading ? " disabled" : ""}>${t.loading ? "Reading…" : t.view ? "Refresh" : "Show latest"}</button>${docked ? `<button type="button" class="primary" data-act="mission" data-id="${esc(docked.missionId)}">Show mission</button>` : ""}</div></li>`;
}

const live = {
	name: "live",
	stations: [],
	missions: [],
	world: worldOf,
	about: (s) => entryOf(s.id)?.description ?? "",
	controls: () => "",
	start() {},
	stop() {},
	extras() {
		const commHolds = data.questions
			.filter((q) => stationForHold(q))
			.map((q) => {
				const st = stationForHold(q);
				const comm = commOf(st);
				return { act: "station", id: st, pane: "commissioning", title: st, sub: comm?.prNumber ? `Commission PR #${comm.prNumber}?` : "Commission Hold" };
			});
		const loose = data.questions
			.filter((q) => !stationForHold(q) && !rockets.get(statusForHold(q)?.missionId)?.hold)
			.map((q) => ({ act: "hold", id: holdKey(q), title: q.request.kind ?? "Hold", sub: q.request.title }));
		const lost = data.statuses.filter((s) => s.needsYou && !rockets.has(s.missionId) && !questionsFor(s.missionId).length).map((s) => ({ act: "mission", id: s.missionId, title: s.missionId, sub: labelOf(s) }));
		return [...commHolds, ...loose, ...lost];
	},
	opened(v) {
		if (v.type === "mission") loadMission(v.id);
		if (v.type === "capcom") data.launches.slice(0, 2).forEach((l) => { if (!ui.threads[l.threadId]?.loading) refreshThread(l.threadId); });
		const st = v.type === "station" && entryOf(v.id);
		if (st && !st.commissioned && !ui.checks[st.name]) recheck(st.name);
	},
	canLaunchTo: (id) => entryOf(id)?.commissioned,
	parts: {
		mission(v) {
			const s = statusOf(v.id);
			if (!s) return "";
			const q = questionsFor(v.id)[0], color = colorOf(v.id), { tabs, body } = missionBody(v, s, q);
			const a = head(`<span class="ttl">${esc(v.id)}</span>${statusHtml(s, q)}`, `<span class="dot" style="background:${esc(color)}"></span><b>${esc(s.profile)}</b>${entryOf(s.station) ? `<button type="button" class="link" data-act="station" data-id="${esc(s.station)}">${esc(s.station)}</button>` : ""}${prHtml(s, q)}`, stepper(v.id)) + `${s.stage === "unreadable" ? "" : rail(s)}${checksHtml(v.id)}${holdAlertHtml(q)}${tabsHtml(tabs, v.tab, "tab")}`;
			const waiting = s.needsYou && !q ? `<p class="hint2">No workflow is asking, so answer through CAPCOM.</p><button type="button" class="btn primary" data-act="capcom">Open CAPCOM</button>` : "";
			return cards(a, body, q ? holdButtons(q, v) : waiting);
		},
		edit: editCard,
		hold(v) {
			const q = data.questions.find((x) => holdKey(x) === v.id);
			if (!q) return "";
			const s = statusForHold(q);
			return cards(head(esc(q.request.title), `<b>${esc(q.request.kind ?? "Hold")}</b><span>run ${esc(q.runId.slice(0, 12))}</span>`) + `<p class="txt">Asked ${esc(when(q.askedAt))}. ${linksOf(q)}</p>`, "", `${holdButtons(q, v)}${s ? `<button type="button" class="btn ghost" data-act="mission" data-id="${esc(s.missionId)}">Open ${esc(s.missionId)}</button>` : ""}`);
		},
		station(v) {
			const st = entryOf(v.id);
			if (!st) return "";
			const here = live.missions.filter((m) => m.station === st.name), past = data.statuses.filter((s) => s.station === st.name && !rockets.has(s.missionId)), props = data.proposals.filter((p) => p.kind === "station-module" && p.station === st.name), open = props.filter((p) => p.state === "open").length;
			const commHold = commissionHoldFor(st.name);
			const tabs = [["overview", "Overview"], ["commissioning", st.commissioned ? "Checks" : commHold ? "Commission ●" : "Commission"], ...(st.sim ? [] : [["design", "Design"]]), ["proposals", `Proposals${open ? ` ${open}` : ""}`]];
			const tab = tabs.some(([k]) => k === v.pane) ? v.pane : st.commissioned ? "overview" : "commissioning";
			const a = head(esc(st.name), `<b>${st.sim ? "Sim Station" : st.commissioned ? "Commissioned" : "Not commissioned"}</b>${st.system ? `<span>${esc(st.system)}</span>` : ""}<span>${esc(plural(landedAt(st.name).length, "mission"))} landed</span>`) + `<p class="txt">${mdInline(st.description)}</p>${st.problem ? `<p class="problem">The runner can't read this entry: ${esc(st.problem)}</p>` : ""}${tabsHtml(tabs, tab, "pane")}`;
			const b = tab === "commissioning" ? commissioningHtml(st)
				: tab === "design" ? designHtml(st)
				: tab === "proposals" ? proposalsHtml(props, v)
				: `${here.length ? here.map(missionRow).join("") : `<p class="txt">Nothing is flying here.</p>`}${past.map((s) => row("mission", s.missionId, s.missionId, labelOf(s))).join("")}${fact("Checks", st.checks.length ? st.checks.map((c) => `<code title="${esc(c.argv.join(" "))}">${esc(c.name)}${c.cases ? "*" : ""}</code>`).join(" ") + (st.checks.some((c) => c.cases) ? " <small>* runs one test</small>" : "") : "None")}${fact("Tests", mini(st.testPaths))}${fact("Setup", mini(st.setup))}${fact("Skills", mini(st.skills))}${fact("Env", mini(st.env))}`;
			const foot = tab === "commissioning" && commHold
				? `${holdButtons(commHold, v)}<button type="button" class="btn ghost" data-act="edit" data-id="stations/${esc(st.name)}.md" data-label="${esc(st.name)}" data-kind="Station Catalog entry" data-station="${esc(st.name)}">Edit Catalog entry</button>`
				: `${st.commissioned ? `<button type="button" class="btn primary" data-act="open-launch" data-id="${esc(st.name)}">Launch a Mission here</button>` : ""}<button type="button" class="btn ghost" data-act="edit" data-id="stations/${esc(st.name)}.md" data-label="${esc(st.name)}" data-kind="Station Catalog entry" data-station="${esc(st.name)}">Edit Catalog entry</button>`;
			return cards(a, b, foot);
		},
		home(v) {
			const home = data.home;
			if (!home) return cards(head("Mission Control", "<b>Earth</b>"), `<p class="txt">Loading…</p>`, "");
			const { tabs, body } = homeBody(v);
			return cards(head("Mission Control", "<b>Earth</b>") + tabsHtml(tabs, v.tab, "tab"), body, `<button type="button" class="btn primary" data-act="open-launch">Launch a Mission</button><button type="button" class="btn ghost" data-act="attach">Attach a Station</button><button type="button" class="btn ghost" data-act="capcom">CAPCOM</button>`);
		},
		launch(v) {
			const ready = data.stations.filter((st) => st.commissioned), profiles = data.home?.profiles ?? [];
			const a = head("Where are we going?", "<b>New Mission</b>") + `<textarea name="request" rows="4" required aria-label="Request" placeholder="What should be true when it lands?"></textarea>`;
			const b = `<label class="fld"><b>Destination</b><select name="station" required>${ready.map((st) => `<option value="${esc(st.name)}"${st.name === v.id ? " selected" : ""}>${esc(st.name)}${st.sim ? " (Sim Station)" : ""}</option>`).join("")}</select></label><p class="hint2">Or tap a planet on the map.</p><label class="fld"><b>Profile</b><select name="profile"><option value="">CAPCOM chooses</option>${profiles.map((p) => `<option value="${esc(p.name)}">${esc(p.title)}</option>`).join("")}</select></label><div class="two"><label class="fld"><b>Pre-launch Hold</b><select name="preLaunch">${HOLD_OPTIONS}</select></label><label class="fld"><b>Land Hold</b><select name="land">${HOLD_OPTIONS}</select></label></div><label class="fld"><b>Mission ID (optional)</b><input name="missionId" pattern="[a-z0-9][a-z0-9\-]{0,39}" placeholder="fix-nav-404" autocomplete="off"></label><p class="problem" data-error>${ready.length ? "" : "No Station is commissioned yet."}</p>`;
			return `<form data-form="launch">${cards(a, b, `<button class="btn go"${ready.length ? "" : " disabled"}>Send to CAPCOM</button>`)}</form>`;
		},
		attach: () => `<form data-form="attach">${cards(head("Attach a Station", "<b>New Station</b>") + `<p class="txt">Adds a Catalog entry and runs the Commissioning checks. If the path doesn't exist yet, the repository is cloned there first.</p>`, `<label class="fld"><b>From GitHub</b><select name="repo" disabled><option value="">Loading your repositories…</option></select></label><p class="hint2" data-repo></p><label class="fld"><b>Name</b><input name="stationName" required pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="docs-site" autocomplete="off"></label><label class="fld"><b>Local path</b><input name="path" required placeholder="C:\\Users\\you\\Programming\\docs-site" autocomplete="off"></label><label class="fld"><b>GitHub repository</b><input name="repository" required pattern="[A-Za-z0-9][\\w.\\-]*/[\\w.\\-]+" placeholder="owner/name" autocomplete="off"></label><p class="problem" data-error></p>`, `<button class="btn go">Attach</button>`)}</form>`,
		new(v) {
			const [label, hint] = KIND_HINTS[v.kind], name = KIND_NAMES[v.kind];
			return `<form data-form="new">${cards(head(`New ${esc(name)}`, "<b>Mission Control</b>") + `<p class="hint2">${esc(hint)}</p>`, `<label class="fld"><b>Name${v.kind === "principle" ? ", after principle-" : ""}</b><input name="itemName" required pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="no-secrets" autocomplete="off"></label><label class="fld"><b>Title</b><input name="title" placeholder="Defaults to the name" autocomplete="off"></label><label class="fld"><b>${esc(label)}</b><textarea name="description" rows="4" required></textarea></label>${v.kind === "rule" ? `<div class="ticks"><label><input type="checkbox" name="nonWaivable" checked> Non-Waivable</label></div><label class="fld"><b>Enforced by</b><textarea name="enforcedBy" rows="2" required placeholder="The runner's gate, a harness permission…"></textarea></label>` : ""}<p class="problem" data-error></p>`, `<button class="btn go">Create</button>`)}</form>`;
		},
		capcom: () => cards(head("CAPCOM", `<b>${esc(plural(data.launches.length, "launch"))}</b>`), data.launches.length ? `<ul class="props">${data.launches.slice(0, 8).map(threadHtml).join("")}</ul>` : `<p class="txt">Nothing has been launched from here yet.</p>`, `<button type="button" class="btn primary" data-act="open-launch">Launch a Mission</button>`),
		refit() {
			const s = data.refit.session, diff = data.refit.diff, busy = ui.refitBusy || s?.status === "working" || s?.status === "verifying";
			if (!s) {
				const a = head("Live Refit Workshop", "<b>Mission Control Drydock</b>") + `<p class="txt">Iterate rapidly on Mission Control itself in an isolated worktree — previews live right in place on this tab with a warm Crew thread. Run checks and land when you're happy.</p>`;
				const b = `<label class="fld"><b>Session name (optional)</b><input name="title" placeholder="e.g. Skyport UI polish" autocomplete="off"></label><label class="fld"><b>First tweak (optional)</b><textarea name="goal" rows="3" placeholder="Leave blank to enter live Refit mode right away and talk through tweaks on CAPCOM Radio…"></textarea></label><p class="problem" data-error>${esc(ui.refitErr)}</p>`;
				return `<form data-form="refit-start">${cards(a, b, `<button class="btn go"${busy ? " disabled" : ""}>Start Refit Drydock</button>`)}</form>`;
			}
			const tone = s.status === "failed" ? "bad" : s.status === "working" || s.status === "verifying" ? "now" : s.status === "pr-open" || s.status === "verified" ? "ok" : "hold";
			const previewTag = data.refit.safeMode
				? `<span class="pill bad"><i></i>Safe mode (main)</span><a class="link" href="/?safe=0">Resume preview</a>`
				: `<span class="pill hold"><i></i>Previewing in place</span><a class="link" href="/?safe=1">Safe mode (main)</a>`;
			const prLink = s.prUrl ? `<a class="link" href="${esc(s.prUrl)}" target="_blank" rel="noreferrer">PR #${esc(s.prNumber)} ↗</a>` : "";
			const a = head(`<span class="ttl">Refit · ${esc(s.id)}</span><span class="pill ${tone}"><i></i>${esc(s.status)}</span>`, `<code>${esc(s.branch)}</code><span>${esc(plural(s.turns, "turn"))}</span>${previewTag}${prLink}`) + `<p class="txt">${esc(s.goal)}</p>`;
			const checks = s.lastCheck
				? `<section><h3>Checks · ${esc(s.lastCheck.summary)}</h3><ul class="wf-mini">${s.lastCheck.steps.map((st) => `<li class="${st.ok ? "done" : "bad"}"><b>${esc(st.name)}</b><span>${esc(st.detail)}</span></li>`).join("")}</ul></section>`
				: "";
			const tweaks = s.tweaks?.length
				? `<section><h3>Tweaks (${esc(String(s.tweaks.length))})</h3><ul class="wf-mini">${s.tweaks.map((t, i) => `<li class="done"><b>#${i + 1}</b><span>${esc(t)}</span></li>`).join("")}</ul></section>`
				: "";
			const reply = s.lastReply ? `<section><h3>Crew latest</h3><p class="said">${esc(s.lastReply)}</p></section>` : "";
			const tweakForm = `<form class="msg" data-form="refit-iterate"><input name="instruction" value="${esc(ui.drafts.refit ?? "")}" data-draft="refit" aria-label="Next tweak" placeholder="Describe your next tweak (or talk on CAPCOM Radio)…" autocomplete="off"${busy ? " disabled" : ""}><button class="btn primary"${busy ? " disabled" : ""}>Send</button><button type="button" class="btn ghost" data-act="refit-undo"${busy ? " disabled" : ""}>Undo</button></form>`;
			const prTitleField = !s.prNumber
				? `<label class="fld"><b>PR title (optional)</b><input name="prTitle" value="${esc(ui.drafts.refitTitle ?? "")}" data-draft="refitTitle" placeholder="${esc(s.goal)}" autocomplete="off"${busy ? " disabled" : ""}></label>`
				: "";
			const err = s.lastError || ui.refitErr ? `<p class="problem">${esc(s.lastError || ui.refitErr)}</p>` : "";
			const b = `<div class="stack">${tweakForm}${err}${reply}${tweaks}${checks}${diff && (diff.commits.length || diff.files.length) ? diffHtml(diff) : `<p class="hint2">${busy ? "Crew is editing the Refit worktree…" : "No file changes yet."}</p>`}${prTitleField}</div>`;
			const foot = `<button type="button" class="btn ghost" data-act="refit-verify"${busy ? " disabled" : ""}>Run checks</button>${s.prNumber ? `<button type="button" class="btn go" data-act="refit-land"${busy ? " disabled" : ""}>Land Refit (PR #${esc(s.prNumber)})</button>` : `<button type="button" class="btn primary" data-act="refit-pr"${busy ? " disabled" : ""}>Verify &amp; open PR</button>`}<button type="button" class="btn no" data-act="refit-discard"${busy ? " disabled" : ""}>Discard</button>`;
			return cards(a, b, foot);
		},
	},
	acts: {
		pane: (id) => { state.view.pane = id; paint(true); },
		closed: () => { state.view.closed = !state.view.closed; paint(); },
		hold: (id) => open({ type: "hold", id }),
		capcom: () => open({ type: "capcom" }),
		refit: () => open({ type: "refit" }),
		"refit-undo": () => runRefitAction(() => undoRefit(), "Undid last Refit change"),
		"refit-verify": () => runRefitAction(() => verifyRefit(), "Refit checks finished"),
		"refit-pr": () => runRefitAction(async () => {
			const title = (ui.drafts.refitTitle ?? "").trim();
			const out = await openRefitPr(title ? { title } : {});
			if (out.ok) ui.drafts.refitTitle = "";
			return out;
		}, "Opened Refit PR"),
		"refit-land": () => runRefitAction(() => landRefit(), "Refit landed on main"),
		"refit-discard": () => runRefitAction(() => discardRefit(), "Discarded Refit Drydock"),
		attach: () => { if (open({ type: "attach" })) fillRepos(sheet.querySelector("form")); },
		new: (kind) => open({ type: "new", kind }),
		"open-launch": (id) => { if (open({ type: "launch", id: entryOf(id)?.commissioned ? id : data.stations.find((s) => s.commissioned)?.name })) sheet.querySelector("textarea")?.focus({ preventScroll: true }); },
		docs: openDocs,
		edit: (path, el) => openEditor(path, el.dataset.label, el.dataset.kind, el.dataset.station),
		"edit-save": saveEdit,
		"edit-cancel": leaveEdit,
		"edit-reload": () => { const e = ui.edit; ui.edit = null; openEditor(e.path, e.label, e.kind, e.station, e.back); },
		confirm: (id) => { ui.confirm = id || null; paint(); },
		trash,
		decide: (id, el) => decide(id, el.dataset.state),
		upkeep: (id, el) => { el.disabled = true; upkeep(id); },
		recheck, commission, "capcom-commission": commissionWithCapcom,
		color: (id, el) => pickColor(id, el.dataset.color),
		thread: refreshThread,
		signal: (key, el) => answerHold(key, el.dataset.choice),
		"hold-note": (key, el) => { state.view.note = key ? { key, choice: el.dataset.choice } : null; paint(true); sheet.querySelector("[data-reason]")?.focus(); },
		"design-undo": (id) => { delete ui.looks[id]; map?.sync(); paint(true); },
	},
	forms: { launch: submitLaunch, attach: submitAttach, new: submitNew, capcom: (f) => sendToCapcom(f.dataset.thread, f.elements.text.value), design: saveDesign, "refit-start": submitRefitStart, "refit-iterate": submitRefitIterate },
};

const editDirty = () => Boolean(ui.edit) && ui.edit.draft !== ui.edit.original;
function canLeave() {
	if (!editDirty()) return true;
	toast("You have unsaved changes. Save or cancel them first", null, null, "stop");
	return false;
}

let shown = "";
function paint(force = false) {
	const v = state.view;
	const html = !v ? "" : v.type === "index" ? indexHtml() : v.type === "edit" && !ui.edit ? "" : state.deck.parts[v.type](v);
	if (v && !html && v.type !== "edit") return close();
	root.classList.toggle("focus", Boolean(v));
	sheet.inert = !v;
	if (!v || !html) return;
	if (force || html !== shown) {
		const body = sheet.querySelector(".card.b");
		const top = body ? body.scrollTop : sheet.scrollTop;
		sheet.innerHTML = shown = html;
		const nextBody = sheet.querySelector(".card.b");
		if (nextBody) nextBody.scrollTop = top;
		else sheet.scrollTop = top;
		if (v.type === "edit" && ui.edit) sheet.querySelector("[data-source]").value = ui.edit.draft;
	}
}

const typing = () => document.activeElement?.matches?.("#sky-sheet :is(input, textarea, select)") || ["launch", "attach", "new", "edit", "index"].includes(state.view?.type);
function changed() {
	paintFleet();
	map?.sync();
	if (state.view && !typing()) paint();
}
const liveChanged = () => { if (state.deck === live) changed(); };

function emitContext() {
	const v = state.view;
	const summary = !v
		? `Skyport map overview (${state.deck?.name ?? "live"} mode)`
		: v.type === "mission"
			? `Mission card ${v.id} (tab ${v.tab ?? "default"})`
			: v.type === "station"
				? `Station card ${v.id} (pane ${v.pane ?? "default"})`
				: `Skyport panel ${v.type}${v.id ? ` (${v.id})` : ""}`;
	window.dispatchEvent(new CustomEvent("skyport:context", { detail: summary }));
}

function open(v) {
	if (!canLeave()) return false;
	ui.edit = null;
	state.view = v;
	paint(true);
	const body = sheet.querySelector(".card.b");
	if (body) body.scrollTop = 0;
	paintFleet();
	map?.calm();
	$("#sky-toast").classList.remove("on");
	sheet.querySelector("h1")?.focus({ preventScroll: true });
	state.deck.opened(v);
	emitContext();
	return true;
}

function close() {
	if (!state.view || !canLeave()) return false;
	ui.edit = null;
	state.view = null;
	paint();
	paintFleet();
	map?.calm();
	emitContext();
	return true;
}

let toastTimer;
function toast(text, id, label = "Review", tone = "") {
	const el = $("#sky-toast");
	el.className = tone;
	el.innerHTML = `<span>${esc(text)}</span>${id ? `<button data-act="mission" data-id="${esc(id)}">${esc(label)}</button>` : ""}`;
	el.classList.add("on");
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => el.classList.remove("on"), tone === "stop" ? 9000 : 5000);
}

function indexHtml() {
	const d = state.deck, sectors = sectorsOf(d.stations), solos = sectors.filter((y) => y.solo).flatMap((y) => y.list);
	const groups = [...sectors.filter((y) => !y.solo), ...(solos.length ? [{ name: "Stations", color: "var(--act)", list: solos }] : [])];
	const line = (s) => {
		const w = d.world(s), here = d.missions.filter((m) => m.station === s.id && !m.landed), n = here.filter(isHold).length;
		return `<button class="st-row${n ? " hold" : ""}${w.site ? " site" : ""}" data-act="station" data-id="${esc(s.id)}" data-find="${esc(`${s.id} ${d.about(s)}`.toLowerCase())}"><i style="--a:${w.look[0]};--b:${w.look[1]}"></i><b>${esc(s.id)}</b><span>${n ? plural(n, "Hold") : here.length ? `${here.length} flying` : w.site ? "Not commissioned" : s.sim ? "Sim" : ""}</span></button>`;
	};
	return cards(head("All Stations", `<b>${plural(d.stations.length, "Station")}</b>`) + `<input class="find" type="search" data-find-box aria-label="Find a Station" placeholder="Find a Station">`, `<div class="index">${groups.map((y) => `<section style="--sys:${y.color}"><h3>${esc(y.name)}</h3>${y.list.map(line).join("")}</section>`).join("")}</div>`, d === live ? `<button class="btn primary" data-act="attach">Attach a Station</button>` : "");
}

function paintFleet() {
	const d = state.deck, held = d.missions.filter(isHold), extras = d.extras(), rest = d.missions.filter((m) => !isHold(m));
	const chip = (m, c) => `<button class="${c}${state.view?.id === m.id ? " on" : ""}" data-act="mission" data-id="${esc(m.id)}">${shipIcon(m.color)}<span><b>${esc(m.id)}</b><small>${esc(c === "f-hold" ? m.ask : m.flight ? { launch: "Lifting off", land: "Landing" }[m.flight.kind] ?? "Moving up" : m.label)}</small></span></button>`;
	const extra = (x) => `<button class="f-hold${state.view?.id === x.id ? " on" : ""}" data-act="${x.act}" data-id="${esc(x.id)}"${x.pane ? ` data-pane="${esc(x.pane)}"` : ""} title="${esc(x.sub)}"><span><b>${esc(x.title)}</b><small>${esc(x.sub)}</small></span></button>`;
	const commChips = d === live
		? data.commissioning
			.filter((c) => commActive(c) && !commissionHoldFor(c.station) && !entryOf(c.station)?.commissioned)
			.map((c) => {
				const wf = c.runId ? ui.workflows[c.runId] : null;
				const running = wf?.steps?.findLast((x) => /run|start/i.test(x.status));
				const age = running ? elapsed(running.startedAt) : elapsed(c.updatedAt);
				const sub = running ? `${stepLabel(running.name)}${age ? ` · ${age}` : ""}` : c.detail;
				return `<button class="f-ship f-capcom${state.view?.type === "station" && state.view?.id === c.station ? " on" : ""}" data-act="station" data-id="${esc(c.station)}" data-pane="commissioning" title="${esc(c.detail)}"><i class="pulse"></i><span><b>Commission · ${esc(c.station)}</b><small>${esc(sub)}</small></span></button>`;
			})
			.join("")
		: "";
	const refitChip = d === live && data.refit.session
		? `<button class="f-ship f-capcom f-refit${state.view?.type === "refit" ? " on" : ""}" data-act="refit" title="${esc(data.refit.session.goal)}"><i class="pulse"></i><span><b>Refit · ${esc(data.refit.session.id)}</b><small>${esc(data.refit.session.detail)}</small></span></button>`
		: "";
	const intake = d === live ? pendingLaunches().map((l) => `<button class="f-ship f-capcom${state.view?.type === "capcom" ? " on" : ""}" data-act="capcom" title="${esc(l.title)}"><i class="pulse"></i><span><b>CAPCOM · ${esc(l.station)}</b><small>${esc(ui.threads[l.threadId]?.view?.status === "running" ? `Briefing · ${elapsed(l.at)}` : `Starting · ${elapsed(l.at)}`)}</small></span></button>`).join("") : "";
	$("#sky-fleet").innerHTML = `<div class="f-holds">${held.length + extras.length ? held.map((m) => chip(m, "f-hold")).join("") + extras.map(extra).join("") : "<p>Nothing needs you</p>"}</div><div class="f-rest">${refitChip}${commChips}${intake}${rest.map((m) => chip(m, "f-ship")).join("")}</div><div class="f-do"><button class="btn quiet" data-act="index">All Stations</button><button class="btn primary" data-act="open-launch">Launch a Mission</button></div>`;
}

function paintModes() {
	const pill = (id, label) => `<button data-act="mode" data-id="${id}" aria-pressed="${state.deck.name === id}">${label}</button>`;
	$("#sky-demo").innerHTML = `${state.deck.controls()}<span class="mode" role="group" aria-label="Data source">${pill("live", "Live")}${pill("demo", "Demo (20 worlds)")}</span>`;
}

async function setMode(name) {
	if (name === state.deck.name || (state.view && !close())) return;
	if (name === "demo") demo ??= (await import("/skyport-demo.js")).createDemo(shell);
	state.deck.stop();
	state.deck = name === "demo" ? demo : live;
	state.deck.start();
	$("#sky-toast").classList.remove("on");
	paintModes();
	changed();
	map?.overviewMap();
}

const shellActs = {
	close,
	mode: setMode,
	mission: (id) => open({ type: "mission", id }),
	home: () => open({ type: "home" }),
	index: () => { if (open({ type: "index" })) sheet.querySelector("[data-find-box]").focus({ preventScroll: true }); },
	station(id, el) {
		if (state.view?.type !== "launch") return open({ type: "station", id, ...(el?.dataset?.pane ? { pane: el.dataset.pane } : {}) });
		if (!state.deck.canLaunchTo(id)) return toast(`${id} isn't commissioned yet`);
		state.view.id = id;
		sheet.querySelector("[name=station]").value = id;
	},
	tab: (id) => { state.view.tab = id; paint(true); const b = sheet.querySelector(".card.b"); if (b) b.scrollTop = 0; },
	"hold-step": (d) => { const h = state.deck.missions.filter(isHold), i = h.findIndex((m) => m.id === state.view?.id); if (h.length) open({ type: "mission", id: h[(i + +d + h.length) % h.length].id }); },
};
const act = (name, id, el) => (state.deck.acts[name] ?? shellActs[name] ?? mapActs[name])?.(id, el);

const shell = {
	get deck() { return state.deck; },
	get view() { return state.view; },
	needs: () => state.deck.missions.filter(isHold).length + state.deck.extras().length,
	navExtra: () => (state.deck === live ? `<button data-act="capcom">CAPCOM</button><button data-act="refit"${data.refit.preview ? ` class="refit-live"` : ""}>${data.refit.preview ? "REFIT LIVE" : data.refit.safeMode && data.refit.session ? "Refit (safe)" : data.refit.session ? "Refit ●" : "Refit"}</button>` : ""),
	overview: () => map?.overviewMap(),
	arrived: changed,
	act, open, close, toast, changed, paint,
};

root.addEventListener("click", (e) => {
	const el = e.target.closest("[data-act]");
	if (el && !el.disabled) act(el.dataset.act, el.dataset.id, el);
});
root.addEventListener("submit", (e) => {
	e.preventDefault();
	const f = e.target;
	if (f.matches("[data-launch]")) state.deck.submit(f);
	else state.deck.forms?.[f.dataset.form]?.(f);
});
root.addEventListener("input", (e) => {
	const t = e.target;
	if (t.matches("[data-reason]")) ui.reasons[t.dataset.reason] = t.value;
	if (t.matches("[data-draft]")) ui.drafts[t.dataset.draft] = t.value;
	if (t.matches("[data-source]")) ui.edit.draft = t.value;
	if (t.matches("[data-find-box]")) {
		const q = t.value.trim().toLowerCase();
		sheet.querySelectorAll(".index section").forEach((s) => { const rows = [...s.querySelectorAll(".st-row")]; rows.forEach((r) => { r.hidden = !r.dataset.find.includes(q); }); s.hidden = rows.every((r) => r.hidden); });
	}
	const form = t.closest("[data-form=design]");
	if (form) {
		const id = form.dataset.station, f = form.elements, draft = (ui.looks[id] ??= { base: readBase(id) });
		draft.look = { style: f.surface.value, palette: Number(f.palette.value), ring: f.ring.checked, moon: f.moon.checked };
		form.querySelector("[data-save]").disabled = Boolean(draft.saving);
		form.querySelector("[data-act=design-undo]").hidden = false;
		map?.sync();
	}
});
root.addEventListener("change", (e) => { if (state.view?.type === "launch" && e.target.name === "station") state.view.id = e.target.value; });
root.addEventListener("mouseover", (e) => { const r = e.target.closest?.(".st-row"); if (r) map?.setHover({ type: "station", id: r.dataset.id }); });
window.addEventListener("keydown", (e) => {
	if (root.hidden || $("dialog[open]")) return;
	if (e.key === "Escape") return state.view?.type === "edit" ? leaveEdit() : close();
	if ((e.ctrlKey || e.metaKey) && e.key === "s" && ui.edit) { e.preventDefault(); return saveEdit(); }
	if (e.key === "Enter" && e.target.matches?.("[data-find-box]")) { const r = [...sheet.querySelectorAll(".st-row")].find((x) => !x.hidden); if (r) act("station", r.dataset.id); return; }
	if (e.target.matches?.("input:not([type=radio]):not([type=checkbox]), textarea, select") || e.ctrlKey || e.metaKey || e.altKey) return;
	if (e.key === "/") { e.preventDefault(); shellActs.index(); }
	if (e.key === "h") shellActs["hold-step"](1);
});
window.addEventListener("beforeunload", (e) => { if (editDirty()) e.preventDefault(); });

let colorPicks = Promise.resolve();
async function pickColor(id, color) {
	colorPicks = colorPicks.then(() => setRocketColor(id, color)).catch(failed("Couldn't save the color"));
	const out = await colorPicks;
	if (!out.ok) return toast(out.error, null, null, "stop");
	data.prefs.rockets[id] = color;
	refresh();
}

let decisions = Promise.resolve();
async function decide(id, next) {
	decisions = decisions.then(() => setProposalState(id, next)).catch(failed("Couldn't save the decision"));
	const out = await decisions;
	if (!out.ok) return toast(out.error, null, null, "stop");
	data.proposals = data.proposals.map((p) => (p.id === id ? { ...p, state: next } : p));
	liveChanged();
}

async function upkeep(id) {
	const out = await launchUpkeep(id).catch(failed("Couldn't launch upkeep"));
	toast(out.ok ? "CAPCOM has it and will bring you a pull request" : out.error, null, null, out.ok ? "" : "stop");
	if (out.ok) load(["launches"]);
	else if (state.view) paint(true);
}

const readBase = (id) => readFile(`stations/${id}.md`).catch(failed(`Couldn't read stations/${id}.md`));

function withLook(content, look) {
	const block = /```json\r?\n([\s\S]*?)\r?\n```/.exec(content);
	if (!block) throw new Error("this entry has no json block to keep its design in");
	const parsed = JSON.parse(block[1]);
	const value = `{ ${Object.entries(look).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(", ")} }`;
	const body = "skyport" in parsed
		? block[1].replace(/"skyport"\s*:\s*\{[^{}]*\}/, () => `"skyport": ${value}`)
		: block[1].replace(/\s*\}\s*$/, () => `${Object.keys(parsed).length ? "," : ""}\n  "skyport": ${value}\n}`);
	if (JSON.stringify(JSON.parse(body).skyport) !== JSON.stringify(look)) throw new Error("couldn't place the design in this entry's json block; use Edit Catalog entry");
	return content.slice(0, block.index) + block[0].replace(block[1], () => body) + content.slice(block.index + block[0].length);
}

async function saveDesign(form) {
	const id = form.dataset.station, draft = ui.looks[id];
	if (!draft?.look || draft.saving) return;
	const sent = draft.look, path = `stations/${id}.md`;
	Object.assign(draft, { saving: true, error: null });
	form.querySelector("[data-save]").disabled = true;
	const fail = (error) => {
		if (ui.looks[id] !== draft) return;
		Object.assign(draft, { saving: false, error, base: readBase(id) });
		if (state.view?.id === id) paint(true);
	};
	const base = await draft.base;
	if (ui.looks[id] !== draft) return;
	if (!base.ok) return fail(base.error);
	let next;
	try {
		next = withLook(base.content, sent);
	} catch (error) {
		return fail(`Couldn't save the design: ${error.message}`);
	}
	const out = await saveFile(path, next, base.hash).catch(failed("Couldn't save"));
	if (!out.ok) return fail(out.conflict ? `${CONFLICT}. Nothing was written. Save again to apply your design to what is on disk now.` : out.error);
	await load(["stations"]);
	if (ui.looks[id] === draft) {
		if (draft.look === sent) delete ui.looks[id];
		else Object.assign(draft, { saving: false, base: Promise.resolve({ ok: true, content: next, hash: out.hash }) });
	}
	toast(`Saved the planet design to ${path}`);
	if (state.view?.id === id) paint(true);
}

async function fillRepos(form) {
	const about = form.querySelector("[data-repo]"), f = form.elements;
	f.stationName.focus({ preventScroll: true });
	const out = await listRepos().catch(failed("Couldn't list your GitHub repositories"));
	if (!form.isConnected) return;
	const repos = out.ok ? out.repos : [];
	f.repo.innerHTML = `<option value="">${!out.ok ? "Fill in the fields below" : repos.length ? "Choose a repository" : "Every repository is attached or archived"}</option>${repos.map((r, j) => `<option value="${j}">${esc(r.repository)}, ${esc(r.visibility)}</option>`).join("")}`;
	f.repo.disabled = !repos.length;
	if (!out.ok) about.textContent = out.error;
	f.repo.addEventListener("change", () => {
		const r = repos[Number(f.repo.value)];
		if (f.repo.value === "" || !r) return (about.textContent = "");
		f.stationName.value = r.station;
		f.repository.value = r.repository;
		f.path.value = r.path;
		about.textContent = `${r.description ?? ""}${r.visibility === "private" ? " GitHub Free doesn't protect branches on private repositories, so its branch protection check can't pass there." : ""}`;
	});
}

async function sending(form, label, call) {
	const button = form.querySelector(".c .btn"), before = button.textContent, error = form.querySelector("[data-error]");
	button.disabled = true;
	button.textContent = label;
	error.textContent = "";
	const out = await call.catch(failed("That didn't work"));
	if (!form.isConnected) return null;
	if (out.ok) return out;
	button.disabled = false;
	button.textContent = before;
	error.textContent = out.error;
	return null;
}

async function submitAttach(form) {
	const f = form.elements, name = f.stationName.value.trim();
	const out = await sending(form, "Attaching and checking…", attachStation({ name, path: f.path.value.trim(), repository: f.repository.value.trim() }));
	if (!out) return;
	ui.checks[name] = { list: out.checklist };
	await load(["stations"]);
	open({ type: "station", id: name });
	toast(`Attached ${name}. Fill in its checks and test paths with Edit Catalog entry, then recheck`);
}

async function submitLaunch(form) {
	const f = form.elements;
	const out = await sending(form, "Launching…", launchMission({ station: f.station.value, profile: f.profile.value, preLaunch: f.preLaunch.value, land: f.land.value, request: f.request.value, missionId: f.missionId.value.trim() }));
	if (!out) return;
	await load(["launches"]);
	open({ type: "capcom" });
	toast("CAPCOM is briefing your mission");
	refreshThread(out.threadId);
}

async function submitRefitStart(form) {
	const title = form.elements.title.value.trim();
	const goal = form.elements.goal.value.trim();
	ui.refitErr = "";
	const out = await sending(form, "Starting Drydock…", startRefit({ title, goal }));
	if (!out) return;
	await load(["refit"]);
	toast("Refit Drydock live in place");
	paint(true);
}

async function submitRefitIterate(form) {
	const instruction = form.elements.instruction.value.trim();
	if (!instruction || ui.refitBusy) return;
	ui.refitBusy = true;
	ui.refitErr = "";
	paint(true);
	const out = await iterateRefit({ instruction }).catch(failed("Couldn't send Refit tweak"));
	ui.refitBusy = false;
	if (!out.ok) ui.refitErr = out.error;
	else {
		ui.drafts.refit = "";
		toast("Sent tweak to Refit Crew");
	}
	await load(["refit"]);
	paint(true);
}

async function runRefitAction(call, okMsg) {
	if (ui.refitBusy) return;
	ui.refitBusy = true;
	ui.refitErr = "";
	paint(true);
	const out = await call().catch(failed("Refit action failed"));
	ui.refitBusy = false;
	if (!out.ok) {
		ui.refitErr = out.error;
		toast(out.error, null, null, "stop");
	} else {
		toast(okMsg);
	}
	await load(["refit"]);
	paint(true);
}

async function submitNew(form) {
	const f = form.elements, kind = state.view.kind;
	const out = await sending(form, "Creating…", createItem({ kind, name: f.itemName.value, title: f.title.value, description: f.description.value, nonWaivable: f.nonWaivable?.checked === true, enforcedBy: f.enforcedBy?.value ?? "" }));
	if (!out) return;
	const label = f.title.value.trim() || out.id.split(":")[1];
	await load(["home"]);
	openEditor(out.path, label, kind, undefined, { view: { type: "home", tab: kind } });
}

async function refreshThread(id) {
	ui.threads[id] = { ...ui.threads[id], loading: true, error: null };
	paint();
	const out = await showThread(id).catch(failed("Couldn't read the thread"));
	ui.threads[id] = { ...ui.threads[id], loading: false, ...(out.ok ? { view: out } : { error: out.error }) };
	if (state.deck === live && state.view?.type === "capcom") paint();
}

async function sendToCapcom(id, text) {
	if (!text.trim()) return;
	ui.threads[id] = { ...ui.threads[id], sending: true, error: null };
	const out = await messageCapcom(id, text).catch(failed("Couldn't send"));
	ui.threads[id] = { ...ui.threads[id], sending: false, error: out.ok ? null : out.error };
	if (out.ok) {
		ui.drafts[id] = "";
		liveToast("Sent to CAPCOM");
	}
	if (state.deck === live && state.view?.type === "capcom") paint(true);
}

async function recheck(id) {
	ui.checks[id] = { ...ui.checks[id], running: true, error: null, refusal: null };
	liveChanged();
	const out = await checkStation(id).catch(failed("Couldn't run the checks"));
	ui.checks[id] = out.ok ? { list: out.checklist } : { list: ui.checks[id].list, error: out.error };
	liveChanged();
}

async function commission(id) {
	ui.checks[id] = { ...ui.checks[id], running: true, error: null, refusal: null };
	liveChanged();
	const out = await commissionStation(id).catch(failed("Couldn't commission"));
	if (out.ok) {
		ui.checks[id] = { list: out.checklist };
		liveToast(`${id} is commissioned`);
		return load(["stations"]);
	}
	ui.checks[id] = out.checklist ? { list: out.checklist, refusal: out.error } : { list: ui.checks[id].list, error: out.error };
	liveChanged();
}

async function commissionWithCapcom(id) {
	ui.checks[id] = { ...ui.checks[id], running: true, error: null, refusal: null };
	liveChanged();
	const out = await launchCommissioning(id).catch(failed("Couldn't launch"));
	ui.checks[id] = out.ok ? { list: out.checklist } : { list: ui.checks[id].list, error: out.error };
	if (out.ok) liveToast(`Commissioning workflow started for ${id}`);
	await load(["commissioning", "questions"]);
}

async function openEditor(path, label, kind, station, back = { view: state.view }) {
	if (!canLeave()) return;
	const file = await readFile(path).catch(failed("Couldn't open it"));
	if (!file.ok) return toast(file.error, null, null, "stop");
	if (!open({ type: "edit", id: path, station })) return;
	ui.edit = { path, label, kind: KIND_NAMES[kind] ?? kind, station, back, hash: file.hash, original: file.content, draft: file.content, error: null, conflict: false };
	paint(true);
	sheet.querySelector("[data-source]").focus({ preventScroll: true });
}

function leaveEdit() {
	if (!canLeave()) return;
	const { back } = ui.edit;
	ui.edit = null;
	state.view = back.view;
	paint(true);
}

async function saveEdit() {
	const e = ui.edit;
	if (!e || e.saving) return;
	const sent = e.draft;
	e.saving = true;
	const out = await saveFile(e.path, sent, e.hash).catch(failed("Couldn't save"));
	e.saving = false;
	if (ui.edit !== e) return;
	if (!out.ok) {
		Object.assign(e, { error: out.conflict ? CONFLICT : out.error, conflict: out.conflict });
		return paint(true);
	}
	Object.assign(e, { hash: out.hash, original: sent, error: null, conflict: false });
	await load(["stations", "home"]);
	if (ui.edit !== e) return;
	const problem = e.station && entryOf(e.station)?.problem;
	if (problem) {
		e.error = `Saved, but the runner can't read this entry: ${problem}`;
		return paint(true);
	}
	if (e.draft !== sent) return;
	leaveEdit();
	toast(`Saved ${e.path}`);
}

async function trash(id) {
	const out = await deleteItem(id).catch(failed("Couldn't delete it"));
	ui.confirm = null;
	toast(out.ok ? `Moved to ${out.trashed}` : out.error, null, null, out.ok ? "" : "stop");
	await load(["home"]);
}

async function answerHold(key, choice) {
	const q = data.questions.find((x) => holdKey(x) === key), reason = (ui.reasons[key] ?? "").trim();
	if (!q) return toast("That Hold is already answered");
	if (choicesOf(q).find((c) => c.value === choice)?.requireReason && !reason) {
		toast(`Say why before you choose ${choice}`, null, null, "stop");
		return sheet.querySelector("[data-reason]")?.focus();
	}
	ui.signaling[key] = true;
	paint(true);
	const out = await signalWorkflow({ runId: q.runId, wait: q.name, choice, ...(reason ? { reason } : {}) }).catch(failed("Couldn't answer the Hold"));
	delete ui.signaling[key];
	if (!out.ok) {
		toast(out.error, null, null, "stop");
		if (state.deck === live && state.view) paint(true);
		return;
	}
	delete ui.reasons[key];
	if (state.deck === live && [key, statusForHold(q)?.missionId].includes(state.view?.id)) close();
	else if (state.deck === live && state.view?.type === "station" && state.view.id === stationForHold(q)) {
		state.view.note = null;
		paint(true);
	}
	liveToast(`Sent "${choice}"`);
	load(["questions", "status", "commissioning", "stations"]);
}

async function fetchDetail(id) {
	const res = await fetch(`/api/mission?id=${encodeURIComponent(id)}`);
	ui.details[id] = res.ok ? await res.json() : { log: [], docs: [], logProblem: `Couldn't load the Mission Log (HTTP ${res.status}).` };
}

async function loadMission(id) {
	await fetchDetail(id).catch(() => {});
	liveChanged();
	const runId = statusOf(id)?.workflowRunId;
	if (!runId) return;
	const wf = await showWorkflow(runId).catch(failed("Couldn't read the workflow"));
	ui.workflows[runId] = wf.ok ? wf : { error: wf.error };
	liveChanged();
}

async function prefetchHolds() {
	const ids = [...new Set(data.questions.map((q) => statusForHold(q)?.missionId).filter(Boolean))];
	if (!ids.length) return;
	await Promise.all(ids.map((id) => fetchDetail(id).catch(() => {})));
	liveChanged();
}

function refresh() {
	live.stations = data.stations.map((st) => ({ id: st.name, system: st.system, sim: st.sim }));
	syncMissions();
	live.missions = [...rockets.values()];
	liveChanged();
}

const get = async (path) => {
	const res = await fetch(path), body = await res.json();
	if (!res.ok) throw new Error(`${path}: ${body.error ?? `HTTP ${res.status}`}`);
	return body;
};
let wasRefitPreview = false;
const loaders = {
	status: async () => { data.statuses = await get("/api/status"); },
	commissioning: async () => { data.commissioning = await get("/api/commissioning"); },
	refit: async () => { const out = await getRefit(); if (out.ok) { data.refit = out; if (out.preview) wasRefitPreview = true; } },
	stations: async () => { data.stations = await get("/api/stations"); },
	home: async () => { data.home = await get("/api/home"); },
	launches: async () => { data.launches = await get("/api/launches"); },
	proposals: async () => { data.proposals = await get("/api/proposals"); },
	prefs: async () => { data.prefs = await get("/api/prefs"); },
	questions: async () => { const out = await listQuestions().catch(() => null); if (out?.ok) data.questions = out.questions; },
};

async function syncWorkflows() {
	const ids = new Set();
	for (const s of data.statuses) {
		if (s.workflowRunId && s.stage !== "recovered" && s.stage !== "unreadable") ids.add(s.workflowRunId);
	}
	for (const c of data.commissioning) {
		if (c.runId && commActive(c)) ids.add(c.runId);
	}
	if (state.deck === live && state.view?.type === "mission") {
		const openRunId = statusOf(state.view.id)?.workflowRunId;
		if (openRunId) ids.add(openRunId);
	}
	if (state.deck === live && state.view?.type === "station") {
		const commRunId = commOf(state.view.id)?.runId;
		if (commRunId) ids.add(commRunId);
	}
	if (!ids.size) return false;
	let dirty = false;
	await Promise.all([...ids].map(async (runId) => {
		const wf = await showWorkflow(runId).catch(failed("Couldn't read the workflow"));
		const next = wf.ok ? wf : { error: wf.error };
		if (JSON.stringify(ui.workflows[runId]) !== JSON.stringify(next)) {
			ui.workflows[runId] = next;
			dirty = true;
		}
	}));
	return dirty;
}

async function load(parts) {
	const results = await Promise.allSettled(parts.map((p) => loaders[p]()));
	const broken = results.find((r) => r.status === "rejected");
	if (broken) liveToast(`Couldn't load the factory's state. ${broken.reason.message}`, null, null, "stop");
	refresh();
	if (parts.includes("status") && parts.includes("stations")) data.loaded = true;
	if (parts.includes("questions") || parts.includes("status")) prefetchHolds();
	if (parts.includes("status") || parts.includes("commissioning")) {
		const wfDirty = await syncWorkflows();
		if (wfDirty) refresh();
	}
	if (parts.includes("status") && state.deck === live && state.view?.type === "mission") loadMission(state.view.id);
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

document.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
showTab(location.hash.length > 1 ? "docs" : "skyport");

let pending = new Set(), timer;
const queue = (parts) => {
	parts.forEach((p) => pending.add(p));
	clearTimeout(timer);
	timer = setTimeout(() => { const next = [...pending]; pending = new Set(); load(next); }, 100);
};
events.addEventListener("status", () => queue(["status", "commissioning", "refit", "proposals", "questions"]));
events.addEventListener("change", () => queue(["stations", "home"]));
let reloadTimer;
events.addEventListener("reload", (e) => {
	if (!data.refit.preview && !wasRefitPreview) return;
	let file = "";
	try { file = JSON.parse(e.data || "{}").file || ""; } catch {}
	clearTimeout(reloadTimer);
	reloadTimer = setTimeout(() => {
		if (/\.css$/i.test(file) && data.refit.preview) {
			document.querySelectorAll('link[rel="stylesheet"]').forEach((link) => {
				const u = new URL(link.href, location.href);
				if (u.origin === location.origin && (!file || u.pathname.endsWith(`/${file}`))) {
					u.searchParams.set("v", String(Date.now()));
					link.href = u.toString();
				}
			});
			toast(`Updated ${file}`);
			return;
		}
		if (!document.activeElement?.matches?.("input, textarea")) location.reload();
	}, 240);
});
window.addEventListener("skyport:voice-refresh", () => load(["status", "commissioning", "refit", "stations", "launches", "questions"]));
window.addEventListener("skyport:voice-ui", (evt) => {
	const d = evt.detail ?? {};
	if (d.type === "close") return close();
	if (d.type === "home") return open({ type: "home" });
	if (d.type === "capcom") return open({ type: "capcom" });
	if (d.type === "refit") return open({ type: "refit" });
	if (d.type === "mission" && d.id && statusOf(d.id)) return open({ type: "mission", id: d.id, ...(d.tab ? { tab: d.tab } : {}) });
	if (d.type === "station" && d.id && entryOf(d.id)) return open({ type: "station", id: d.id, ...(d.pane ? { pane: d.pane } : {}) });
});

state.deck = live;
sheet.inert = true;
paintModes();
paintFleet();
await load(["status", "commissioning", "refit", "stations", "home", "launches", "proposals", "questions", "prefs"]);
try {
	map = await import("/skyport-map.js");
	mapActs = map.startMap(shell);
} catch (error) {
	map = null;
	$("#sky-fault").hidden = false;
	$("#sky-fault").textContent = `The map couldn't start: ${error.message}. Everything else still works from the bar below.`;
}

async function syncLaunches() {
	const watch = new Set(pendingLaunches().map((l) => l.threadId));
	if (state.deck === live && state.view?.type === "capcom") {
		data.launches.slice(0, 2).forEach((l) => watch.add(l.threadId));
	}
	if (!watch.size) return false;
	let dirty = false;
	await Promise.all([...watch].map(async (id) => {
		const out = await showThread(id).catch(() => null);
		if (!out?.ok) return;
		if (JSON.stringify(ui.threads[id]?.view) !== JSON.stringify(out)) {
			ui.threads[id] = { ...ui.threads[id], loading: false, error: null, view: out };
			dirty = true;
		}
	}));
	return dirty;
}

setInterval(async () => {
	if (document.hidden) return;
	let dirty = false;
	const hasRefit = Boolean(data.refit.session);
	const hasComm = data.commissioning.some(commActive) || data.questions.some((q) => q.request.kind === "commission");
	const hasActive = data.statuses.some((s) => s.stage !== "recovered" && s.stage !== "unreadable") || pendingLaunches().length > 0 || hasComm || hasRefit;
	if (hasActive) {
		const prev = JSON.stringify(data.statuses);
		await loaders.status().catch(() => {});
		if (JSON.stringify(data.statuses) !== prev) dirty = true;
		const prevComm = JSON.stringify(data.commissioning);
		await loaders.commissioning().catch(() => {});
		if (JSON.stringify(data.commissioning) !== prevComm) {
			dirty = true;
			await loaders.stations().catch(() => {});
		}
		if (hasRefit || state.view?.type === "refit") {
			const prevRefit = JSON.stringify(data.refit);
			await loaders.refit().catch(() => {});
			if (JSON.stringify(data.refit) !== prevRefit) dirty = true;
		}
	}
	const out = await listQuestions().catch(() => null);
	if (out?.ok && JSON.stringify(out.questions) !== JSON.stringify(data.questions)) {
		data.questions = out.questions;
		dirty = true;
		prefetchHolds();
	}
	if (await syncWorkflows()) dirty = true;
	if (await syncLaunches()) dirty = true;
	if (state.deck === live && state.view?.type === "mission" && hasActive) {
		await fetchDetail(state.view.id).catch(() => {});
		dirty = true;
	}
	if (dirty || hasActive) refresh();
}, 4000);
