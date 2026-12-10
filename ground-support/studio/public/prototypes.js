const ROUNDS = [
	{
		id: "r4",
		label: "Round 4 · Cloudrise × Space",
		maxPerModel: 3,
		panel: [
			{ slug: "r4-opus-5-5", label: "Opus 5.5" },
			{ slug: "r4-sonnet-5-5", label: "Sonnet 5.5" },
		],
	},
	{
		id: "r3",
		label: "Round 3 · Finalists",
		maxPerModel: 3,
		panel: [
			{ slug: "r3-opus-5-5", label: "Opus 5.5" },
			{ slug: "r3-sonnet-5-5", label: "Sonnet 5.5" },
		],
	},
	{
		id: "r2",
		label: "Round 2 · WebGL / 3D",
		maxPerModel: 5,
		panel: [
			{ slug: "r2-opus-5-5", label: "Opus 5.5" },
			{ slug: "r2-sonnet-5-5", label: "Sonnet 5.5" },
			{ slug: "r2-fable-5-2", label: "Fable 5.2" },
			{ slug: "r2-grok", label: "Grok 4.7" },
			{ slug: "r2-sol-6-2", label: "Sol 6.2" },
			{ slug: "r2-gemini-4-neon", label: "Gemini 4 Neon" },
			{ slug: "r2-astra-6-2", label: "Astra 6.2" },
			{ slug: "r2-muse-wonder-full", label: "Muse Wonder Full 1.0" },
		],
	},
	{
		id: "r1",
		label: "Round 1",
		maxPerModel: 5,
		panel: [
			{ slug: "opus-5-5", label: "Opus 5.5" },
			{ slug: "sonnet-5-5", label: "Sonnet 5.5" },
			{ slug: "fable-5-2", label: "Fable 5.2" },
			{ slug: "gemini-4-neon", label: "Gemini 4 Neon" },
			{ slug: "sol-6-2", label: "Sol 6.2" },
			{ slug: "grok", label: "Grok 4.7" },
			{ slug: "astra-6-2", label: "Astra 6.2" },
			{ slug: "muse-wonder-full", label: "Muse Wonder Full 1.0" },
		],
	},
];

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const state = { round: "r4", models: new Map(), slug: ROUNDS[0].panel[0].slug, variant: "v1", loadedUrl: "", userPicked: false };

const activeRound = () => ROUNDS.find((r) => r.id === state.round) ?? ROUNDS[0];

function allFlat() {
	const out = [];
	for (const slot of activeRound().panel) {
		const m = state.models.get(slot.slug);
		for (const v of m?.variants ?? []) out.push({ slug: slot.slug, variant: v.id });
	}
	return out;
}

function activeEntry() {
	const m = state.models.get(state.slug);
	const variants = m?.variants ?? [];
	const v = variants.find((item) => item.id === state.variant) ?? variants[0] ?? null;
	if (v) state.variant = v.id;
	return { model: m, variants, current: v };
}

function roundCount(r) {
	return r.panel.reduce((acc, slot) => acc + (state.models.get(slot.slug)?.variants.length ?? 0), 0);
}

function roundTotal(r) {
	return r.panel.length * r.maxPerModel;
}

function renderBar() {
	const bar = document.querySelector("#proto-bar");
	const empty = document.querySelector("#proto-empty");
	const frame = document.querySelector("#proto-frame");
	if (!bar || !empty || !frame) return;
	const round = activeRound();
	const { model, variants, current } = activeEntry();
	const totalReady = roundCount(round);
	const totalGoal = roundTotal(round);
	const roundButtons = ROUNDS.map((r) => `<button class="proto-var" data-proto-round="${esc(r.id)}" aria-selected="${r.id === state.round}">${esc(r.label)} (${roundCount(r)}/${roundTotal(r)})</button>`).join("");
	const modelButtons = round.panel.map((slot) => {
		const m = state.models.get(slot.slug);
		const count = m?.variants.length ?? 0;
		const title = m?.model || slot.label;
		return `<button class="proto-pill${count >= round.maxPerModel ? " ready" : ""}" data-proto-model="${esc(slot.slug)}" aria-selected="${slot.slug === state.slug}">${esc(title)}<span class="count">${count}/${round.maxPerModel}</span></button>`;
	}).join("");
	const varIds = Array.from({ length: round.maxPerModel }, (_, i) => `v${i + 1}`);
	const varButtons = varIds.map((id, idx) => {
		const found = variants.find((v) => v.id === id);
		return `<button class="proto-var" data-proto-var="${id}" aria-selected="${current?.id === id}"${found ? "" : " disabled"} title="${esc(found?.title ?? "Not ready yet")}">${idx + 1}${found ? ` · ${esc(found.title)}` : ""}</button>`;
	}).join("");
	const openLink = current ? `<a class="proto-var" href="${esc(current.url)}" target="_blank" rel="noreferrer" style="text-decoration:none">Open full tab ↗</a>` : "";
	bar.innerHTML = `<div class="proto-row">
			<div class="proto-actions">${roundButtons}</div>
			<div class="proto-actions">
				<span class="proto-meta"><b>${totalReady}</b> / ${totalGoal} ready</span>
				<button class="proto-var" id="proto-prev" title="Previous ([)">← Prev</button>
				<button class="proto-var" id="proto-next" title="Next (])">Next →</button>
				<button class="proto-var" id="proto-reload" title="Reload current prototype">↻</button>
				${openLink}
			</div>
		</div>
		<div class="proto-row">
			<div class="proto-models" role="tablist" aria-label="Models">${modelButtons}</div>
		</div>
		<div class="proto-row">
			<div class="proto-variants" role="tablist" aria-label="Variations">${varButtons}</div>
			<div class="proto-meta">${current ? `<b>${esc(model?.model ?? state.slug)} — ${esc(current.title)}</b>${current.tagline ? `<span>· ${esc(current.tagline)}</span>` : ""}` : `<span>Waiting for <b>${esc(round.panel.find((p) => p.slug === state.slug)?.label ?? state.slug)}</b> (${esc(round.label)})…</span>`}</div>
		</div>`;

	bar.querySelectorAll("[data-proto-round]").forEach((b) => b.addEventListener("click", () => {
		state.round = b.dataset.protoRound;
		state.userPicked = true;
		const r = activeRound();
		const readyFirst = r.panel.find((p) => (state.models.get(p.slug)?.variants.length ?? 0) > 0) ?? r.panel[0];
		state.slug = readyFirst.slug;
		state.variant = "v1";
		renderBar();
	}));
	bar.querySelectorAll("[data-proto-model]").forEach((b) => b.addEventListener("click", () => {
		state.userPicked = true;
		state.slug = b.dataset.protoModel;
		const nextVars = state.models.get(state.slug)?.variants ?? [];
		if (nextVars.length && !nextVars.some((v) => v.id === state.variant)) state.variant = nextVars[0].id;
		renderBar();
	}));
	bar.querySelectorAll("[data-proto-var]").forEach((b) => b.addEventListener("click", () => {
		state.userPicked = true;
		state.variant = b.dataset.protoVar;
		renderBar();
	}));
	bar.querySelector("#proto-prev")?.addEventListener("click", () => step(-1));
	bar.querySelector("#proto-next")?.addEventListener("click", () => step(1));
	bar.querySelector("#proto-reload")?.addEventListener("click", () => {
		if (!current) return;
		state.loadedUrl = "";
		frame.src = `${current.url}?t=${Date.now()}`;
		state.loadedUrl = current.url;
	});

	if (current) {
		empty.hidden = true;
		frame.hidden = false;
		if (state.loadedUrl !== current.url && !document.querySelector("#prototypes").hidden) {
			state.loadedUrl = current.url;
			frame.src = current.url;
		}
	} else {
		frame.hidden = true;
		empty.hidden = false;
		empty.innerHTML = `<h2>${esc(round.panel.find((p) => p.slug === state.slug)?.label ?? state.slug)} · ${esc(round.label)}</h2><p>Round 4 (Cloudrise ergonomics + Gravity Garden art style + deep space background) is generating now. Flip to Round 3 anytime to compare, or stay here — this view auto-refreshes every 3 seconds as each take lands.</p>`;
	}
}

function step(delta) {
	const items = allFlat();
	if (!items.length) return;
	state.userPicked = true;
	const idx = items.findIndex((i) => i.slug === state.slug && i.variant === state.variant);
	const next = items[(idx === -1 ? 0 : idx + delta + items.length) % items.length];
	state.slug = next.slug;
	state.variant = next.variant;
	renderBar();
}

async function refresh() {
	try {
		const res = await fetch("/api/prototypes");
		if (!res.ok) return;
		const body = await res.json();
		const hadCurrent = Boolean(activeEntry().current);
		const prevSig = JSON.stringify([...state.models.entries()]);
		state.models = new Map((body.models ?? []).map((m) => [m.slug, m]));
		if (!hadCurrent && !state.userPicked) {
			const firstReady = allFlat()[0];
			if (firstReady) {
				state.slug = firstReady.slug;
				state.variant = firstReady.variant;
			}
		}
		const nextSig = JSON.stringify([...state.models.entries()]);
		if (prevSig !== nextSig || !document.querySelector("#proto-bar")?.children.length) renderBar();
	} catch {
	}
}

window.addEventListener("keydown", (e) => {
	const sec = document.querySelector("#prototypes");
	if (!sec || sec.hidden || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.("input, textarea, select")) return;
	if (e.key === "[") step(-1);
	else if (e.key === "]") step(1);
	else if (/^[1-5]$/.test(e.key)) {
		const id = `v${e.key}`;
		if (state.models.get(state.slug)?.variants.some((v) => v.id === id)) {
			state.userPicked = true;
			state.variant = id;
			renderBar();
		}
	}
});

const protoTab = document.querySelector('[data-tab="prototypes"]');
const showProtos = new URLSearchParams(location.search).has("prototypes") || location.hash === "#prototypes";
if (protoTab && showProtos) {
	protoTab.hidden = false;
	protoTab.addEventListener("click", () => {
		renderBar();
		refresh();
	});
	setInterval(() => {
		if (!document.hidden && !document.querySelector("#prototypes")?.hidden) refresh();
	}, 3000);
	refresh();
	requestAnimationFrame(() => protoTab.click());
}
