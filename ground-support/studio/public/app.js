const EDGE_COLORS = {
	involves: "#5b9cf5",
	runs: "#e8a33d",
	flies: "#e0c94f",
	follows: "#f06a6a",
	applies: "#b07cf0",
	targets: "#4fc28a",
	uses: "#4fc2c2",
};
const VERBS = { involves: "involves", runs: "runs", flies: "flies", follows: "follows", applies: "applies", targets: "targets", uses: "uses" };
const KIND_NAMES = {
	role: "Role",
	step: "CAPCOM step",
	command: "Runner command",
	profile: "Profile",
	procedure: "Procedure",
	rule: "Flight Rule",
	principle: "Principle",
	station: "Station",
	template: "Template",
};
const ITEM_KINDS = ["rule", "principle", "procedure", "profile", "station", "template"];
const TRASH = "ground-support/studio/.trash/";

const COLUMNS = [
	[{ title: "Roles", kind: "role" }],
	[{ title: "CAPCOM steps", kind: "step" }],
	[{ title: "Runner commands", kind: "command" }],
	[{ title: "Profiles", kind: "profile" }, { title: "Procedures", kind: "procedure" }],
	[{ title: "Flight Rules", kind: "rule" }],
	[{ title: "Principles", kind: "principle" }],
	[{ title: "Stations", kind: "station" }, { title: "Templates", kind: "template" }],
];

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const byOrder = (a, b) => a.order - b.order || a.label.localeCompare(b.label);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

const state = { graph: { nodes: [], edges: [], problems: [] }, selected: null, hovered: null };
const editor = { path: null, hash: null, original: "", editable: false };

const nodeById = (id) => state.graph.nodes.find((n) => n.id === id);
const itemEl = (id) => $("#map").querySelector(`.item[data-id="${CSS.escape(id)}"]`);
const membersOf = (kind) => state.graph.nodes.filter((n) => n.kind === kind).sort(byOrder);

function tagOf(n) {
	if (n.kind === "role" && n.meta.model) return `<span class="tag">${esc(n.meta.model)}</span>`;
	if (n.kind === "station" && n.meta.sim) return `<span class="tag">sim</span>`;
	if (n.kind === "station" && !n.meta.commissioned) return `<span class="tag warn">not commissioned</span>`;
	return "";
}

function renderMap() {
	const usedBy = new Map();
	for (const e of state.graph.edges) usedBy.set(e.target, (usedBy.get(e.target) ?? 0) + 1);
	const columns = COLUMNS.map((sections, col) => {
		const body = sections
			.map(({ title, kind }) => {
				const members = membersOf(kind);
				if (members.length === 0) return "";
				const items = members
					.map((n) => {
						const num = n.kind === "step" ? `<span class="num">${esc(n.name)}</span>` : "";
						const used = usedBy.get(n.id) ?? 0;
						return `<button class="item k-${n.kind}" data-id="${esc(n.id)}" data-col="${col}" title="${esc(n.description)}">${num}<span class="name">${esc(n.label)}</span>${tagOf(n)}<span class="deg" title="referenced by ${used}">${used}</span></button>`;
					})
					.join("");
				return `<h4>${title} <span>${members.length}</span></h4>${items}`;
			})
			.join("");
		return `<div class="col">${body}</div>`;
	});

	$("#map").innerHTML = `<svg id="wires"><defs>${Object.entries(EDGE_COLORS)
		.map(([kind, color]) => `<marker id="arrow-${kind}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${color}"/></marker>`)
		.join("")}</defs></svg><div class="cols">${columns.join("")}</div>`;
	highlight();
	applySearch();
}

function highlight() {
	const id = state.hovered ?? state.selected;
	const map = $("#map");
	const svg = $("#wires");
	svg.querySelectorAll("path.wire").forEach((p) => p.remove());
	map.querySelectorAll(".item").forEach((el) => el.classList.remove("self", "out", "in", "selected"));
	if (state.selected) itemEl(state.selected)?.classList.add("selected");

	const self = id && itemEl(id);
	map.classList.toggle("focusing", Boolean(self));
	if (!self) return;
	self.classList.add("self");

	svg.setAttribute("width", map.scrollWidth);
	svg.setAttribute("height", map.scrollHeight);
	const origin = map.getBoundingClientRect();
	const box = (el) => {
		const r = el.getBoundingClientRect();
		const left = r.left - origin.left + map.scrollLeft;
		const top = r.top - origin.top + map.scrollTop;
		return { left, right: left + r.width, mid: top + r.height / 2, col: Number(el.dataset.col) };
	};

	const paths = [];
	for (const e of state.graph.edges) {
		const outgoing = e.source === id;
		if (!outgoing && e.target !== id) continue;
		const other = itemEl(outgoing ? e.target : e.source);
		if (!other) continue;
		other.classList.add(outgoing ? "out" : "in");
		const [from, to] = outgoing ? [box(self), box(other)] : [box(other), box(self)];
		let d;
		if (from.col === to.col) {
			const bulge = (30 + Math.abs(to.mid - from.mid) * 0.15) * (outgoing ? 1 : -1);
			const x = outgoing ? from.right : from.left;
			d = `M${x},${from.mid} C${x + bulge},${from.mid} ${x + bulge},${to.mid} ${x},${to.mid}`;
		} else {
			const forward = from.col < to.col;
			const x1 = forward ? from.right : from.left;
			const x2 = forward ? to.left : to.right;
			const dx = (x2 - x1) / 2;
			d = `M${x1},${from.mid} C${x1 + dx},${from.mid} ${x2 - dx},${to.mid} ${x2},${to.mid}`;
		}
		paths.push(`<path class="wire" d="${d}" stroke="${EDGE_COLORS[e.kind]}" marker-end="url(#arrow-${e.kind})"/>`);
	}
	svg.insertAdjacentHTML("beforeend", paths.join(""));
}

function applySearch() {
	const q = $("#search").value.trim().toLowerCase();
	$("#map").classList.toggle("searching", Boolean(q));
	$("#map").querySelectorAll(".item").forEach((el) => {
		const node = nodeById(el.dataset.id);
		el.classList.toggle("match", Boolean(q) && Boolean(node) && `${node.id} ${node.label}`.toLowerCase().includes(q));
	});
}

function occurrenceList(occurrences) {
	return occurrences.map((o) => `<div class="occ" data-file="${esc(o.file)}" data-line="${o.line}"><code>${esc(o.file)}:${o.line}</code><div>${esc(o.text)}</div></div>`).join("");
}

function relationList(edges, otherEnd) {
	if (edges.length === 0) return `<p class="desc">None.</p>`;
	return edges
		.map((e) => ({ e, other: nodeById(otherEnd(e)) }))
		.sort((a, b) => a.e.kind.localeCompare(b.e.kind) || a.other.label.localeCompare(b.other.label))
		.map(({ e, other }) => `<details class="rel"><summary><span class="verb">${VERBS[e.kind]}</span><span class="badge k-${other.kind}">${KIND_NAMES[other.kind]}</span><a data-node="${esc(other.id)}">${esc(other.label)}</a> <span class="count">×${e.occurrences.length}</span></summary>${occurrenceList(e.occurrences)}</details>`)
		.join("");
}

function problemText(p) {
	if (p.kind === "dangling") return `refers to ${p.target}, which doesn't exist`;
	if (p.kind === "broken-link") return `broken link to ${p.target}`;
	return p.text;
}

function metaRows(node) {
	const m = node.meta;
	const yes = (v) => (v ? "Yes" : "No");
	const rows = {
		role: m.provider ? [["Provider", m.provider], ["Harness", m.harness], ["Model", m.model]] : [],
		station: [["Commissioned", yes(m.commissioned)], ["Sim Station", yes(m.sim)]],
		rule: [["Non-Waivable", yes(m.nonWaivable)], ["Enforced by", m.enforcedBy || "—"]],
		principle: [["Frontmatter name", m.name ?? "—"]],
	}[node.kind] ?? [];
	return rows.length ? `<table class="meta">${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}</table>` : "";
}

function renderDetails() {
	const node = state.selected && nodeById(state.selected);
	if (!node) return renderOverview();
	const uses = state.graph.edges.filter((e) => e.source === node.id);
	const usedBy = state.graph.edges.filter((e) => e.target === node.id);
	const problems = state.graph.problems.filter((p) => p.node === node.id);
	const where = node.path ? `<p class="path">${esc(node.path)}${node.line > 1 ? `:${node.line}` : ""}</p>` : "";
	const title = node.kind === "step" ? `${node.name}. ${node.label}` : node.label;

	$("#details").innerHTML = `
		<div class="title-row">
			<h2><span class="badge k-${node.kind}">${KIND_NAMES[node.kind]}</span>${esc(title)}</h2>
			${ITEM_KINDS.includes(node.kind) ? `<button class="danger" id="delete-item">Delete</button>` : ""}
		</div>
		${where}
		<p class="desc">${esc(node.description)}</p>
		${metaRows(node)}
		${problems.map((p) => `<p class="problem">⚠ ${esc(p.file)}:${p.line} — ${esc(problemText(p))}</p>`).join("")}
		<h3>Refers to (${uses.length})</h3>${relationList(uses, (e) => e.target)}
		<h3>Referenced by (${usedBy.length})</h3>${relationList(usedBy, (e) => e.source)}`;
}

function renderOverview() {
	const { nodes, edges, problems } = state.graph;
	const counts = Object.entries(KIND_NAMES)
		.map(([kind, name]) => [nodes.filter((n) => n.kind === kind).length, name])
		.map(([n, name]) => plural(n, name))
		.join(" · ");
	const inbound = new Set(edges.map((e) => e.target));
	const orphans = nodes.filter((n) => n.kind !== "step" && !inbound.has(n.id)).sort(byOrder);
	$("#details").innerHTML = `
		<h2>Mission Control</h2>
		<p class="desc">${counts} · ${plural(edges.length, "reference")}.</p>
		<p class="desc">The map reads left to right as a mission flies: who acts, CAPCOM's steps, the runner commands they run, the Profile, and the Flight Rules, Principles, Stations and templates underneath. Hover an item to see what it connects to. Click it to pin it, read each reference at its exact line, and edit the file it comes from. The number on each item is how many things refer to it.</p>
		<h3>Problems (${problems.length})</h3>
		${occurrenceList(problems.map((p) => ({ ...p, text: problemText(p) }))) || `<p class="desc">None.</p>`}
		<h3>Nothing refers here (${orphans.length})</h3>
		<p>${orphans.map((n) => `<a class="rel" data-node="${esc(n.id)}">${esc(n.label)}</a>`).join(", ") || "None."}</p>`;
}

function showEditor(visible) {
	$("#editor").hidden = !visible;
	$("#panel").classList.toggle("no-editor", !visible);
}

function select(id) {
	state.selected = id;
	history.replaceState(null, "", id ? `#${id}` : location.pathname);
	highlight();
	renderDetails();
	const node = id && nodeById(id);
	if (!node?.path) return showEditor(false);
	showEditor(true);
	const files = [...new Set([node.path, ...node.files])];
	$("#file-picker").innerHTML = files.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join("");
	const line = node.line > 1 ? node.line : undefined;
	if (files.includes(editor.path)) {
		$("#file-picker").value = editor.path;
		if (editor.path === node.path && line) jumpTo(line, false);
	} else openFile(node.path, line, false);
}

const isDirty = () => editor.path && editor.editable && $("#source").value !== editor.original;

function setStatus(text, cls = "") {
	$("#editor-status").textContent = text;
	$("#editor-status").className = cls;
}

async function openFile(path, line, focus = true) {
	if (path !== editor.path && isDirty() && !confirm(`Discard unsaved changes to ${editor.path}?`)) {
		$("#file-picker").value = editor.path;
		return;
	}
	if (path !== editor.path) {
		const res = await fetch(`/api/file?path=${encodeURIComponent(path)}`);
		if (!res.ok) return setStatus((await res.json()).error, "error");
		const file = await res.json();
		Object.assign(editor, { path, hash: file.hash, original: file.content, editable: file.editable });
		$("#source").value = file.content;
		$("#source").readOnly = !file.editable;
		$("#save").disabled = !file.editable;
		setStatus(file.editable ? "saved" : "read-only");
	}
	if (![...$("#file-picker").options].some((o) => o.value === path)) {
		$("#file-picker").insertAdjacentHTML("beforeend", `<option value="${esc(path)}">${esc(path)}</option>`);
	}
	$("#file-picker").value = path;
	if (line) jumpTo(line, focus);
}

function jumpTo(line, focus) {
	const source = $("#source");
	const lines = source.value.split("\n");
	const start = lines.slice(0, line - 1).reduce((sum, l) => sum + l.length + 1, 0);
	if (focus) {
		source.focus();
		source.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
	}
	const lineHeight = parseFloat(getComputedStyle(source).lineHeight);
	source.scrollTop = Math.max(0, (line - 4) * lineHeight);
}

async function save() {
	if (!isDirty()) return;
	setStatus("saving…");
	const res = await fetch(`/api/file?path=${encodeURIComponent(editor.path)}`, {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ content: $("#source").value, baseHash: editor.hash }),
	});
	const body = await res.json();
	if (!res.ok) return setStatus(res.status === 409 ? "changed on disk — Reload, then reapply" : body.error, "error");
	editor.hash = body.hash;
	editor.original = $("#source").value;
	setStatus("saved");
}

async function reload() {
	if (isDirty() && !confirm("Discard unsaved changes and reload from disk?")) return;
	const path = editor.path;
	editor.path = null;
	await openFile(path);
}

async function checkOpenFile() {
	if (!editor.path) return;
	const res = await fetch(`/api/file?path=${encodeURIComponent(editor.path)}`);
	if (!res.ok) return setStatus("file no longer exists", "error");
	const file = await res.json();
	if (file.hash === editor.hash) return;
	if (isDirty()) return setStatus("changed on disk — Reload, then reapply", "error");
	Object.assign(editor, { hash: file.hash, original: file.content });
	const { selectionStart, scrollTop } = $("#source");
	$("#source").value = file.content;
	$("#source").selectionStart = $("#source").selectionEnd = selectionStart;
	$("#source").scrollTop = scrollTop;
	setStatus("updated from disk");
}

async function refresh() {
	state.graph = await (await fetch("/api/graph")).json();
	if (state.selected && !nodeById(state.selected)) state.selected = null;
	renderMap();
	renderDetails();
	await checkOpenFile();
}

function focusNode(id) {
	select(id);
	itemEl(id)?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
}

$("#map").addEventListener("click", (evt) => {
	const item = evt.target.closest(".item");
	select(item && item.dataset.id !== state.selected ? item.dataset.id : null);
});
$("#map").addEventListener("pointerover", (evt) => {
	const id = evt.target.closest(".item")?.dataset.id ?? null;
	if (id === state.hovered) return;
	state.hovered = id;
	highlight();
});
$("#map").addEventListener("pointerleave", () => {
	state.hovered = null;
	highlight();
});
window.addEventListener("resize", highlight);
window.addEventListener("studio:open", (evt) => focusNode(evt.detail));

$("#details").addEventListener("click", (evt) => {
	const link = evt.target.closest("[data-node]");
	if (link) {
		evt.preventDefault();
		return focusNode(link.dataset.node);
	}
	if (evt.target.closest("#delete-item")) return openDelete(nodeById(state.selected));
	const occ = evt.target.closest(".occ");
	if (occ) openFile(occ.dataset.file, Number(occ.dataset.line)).then(() => showEditor(true));
});

$("#file-picker").addEventListener("change", (evt) => openFile(evt.target.value));
$("#save").addEventListener("click", save);
$("#reload").addEventListener("click", reload);
$("#source").addEventListener("input", () => (isDirty() ? setStatus("unsaved", "dirty") : setStatus("saved")));
document.addEventListener("keydown", (evt) => {
	if ((evt.ctrlKey || evt.metaKey) && evt.key === "s") {
		evt.preventDefault();
		save();
	}
});
window.addEventListener("beforeunload", (evt) => {
	if (isDirty()) evt.preventDefault();
});

$("#search").addEventListener("input", applySearch);
$("#search").addEventListener("keydown", (evt) => {
	if (evt.key !== "Enter") return;
	const match = $("#map").querySelector(".item.match");
	if (!match) return;
	evt.target.value = "";
	applySearch();
	focusNode(match.dataset.id);
});

$("#legend").innerHTML = Object.entries(EDGE_COLORS)
	.map(([kind, color]) => `<span><i style="background:${color}"></i>${VERBS[kind]}</span>`)
	.join("");

const KIND_HINTS = {
	rule: ["Rule text", "Creates flight-rules/<name>.md with the rule, its Non-Waivable flag and what enforces it."],
	principle: ["Description: when to apply it", "Creates modules/principles/principle-<name>/SKILL.md with name and description frontmatter. Every Flight Kit packs it."],
	procedure: ["Description", "Creates modules/procedures/<name>.md."],
	profile: ["Description: when to use it", "Creates profiles/<name>.md with a Stages table and the json block the runner reads."],
	station: ["Description", "Creates stations/<name>.md, not commissioned, with an empty json block for the runner to fill in."],
	template: ["Description: who writes it and when", "Creates templates/<name>.md with an empty text block."],
};

function syncCreateForm() {
	const form = $("#create-form");
	const kind = form.kind.value;
	form.querySelectorAll("[data-for]").forEach((el) => (el.hidden = !el.dataset.for.split(" ").includes(kind)));
	form.enforcedBy.required = kind === "rule";
	$("#name-prefix").textContent = kind === "principle" ? "principle-" : "";
	$("#description-label").textContent = KIND_HINTS[kind][0];
	$("#create-hint").textContent = KIND_HINTS[kind][1];
}

function openCreate() {
	const form = $("#create-form");
	form.reset();
	$("#create-error").textContent = "";
	syncCreateForm();
	$("#create-dialog").showModal();
	form.itemName.focus();
}

$("#new-item").addEventListener("click", openCreate);
$("#create-form").addEventListener("change", syncCreateForm);
$("#create-form").addEventListener("submit", async (evt) => {
	if (evt.submitter?.value !== "create") return;
	evt.preventDefault();
	const form = evt.target;
	const res = await fetch("/api/items", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			kind: form.kind.value,
			name: form.itemName.value,
			title: form.title.value,
			description: form.description.value,
			nonWaivable: form.nonWaivable.checked,
			enforcedBy: form.enforcedBy.value,
		}),
	});
	const out = await res.json();
	if (!res.ok) return ($("#create-error").textContent = out.error);
	$("#create-dialog").close();
	await refresh();
	focusNode(out.id);
});

let pendingDelete;

function openDelete(node) {
	if (!node) return;
	pendingDelete = node;
	const usedBy = state.graph.edges.filter((e) => e.target === node.id);
	const refs = usedBy.flatMap((e) => e.occurrences);
	const where = node.kind === "principle" ? node.path.replace(/\/SKILL\.md$/, "/") : node.path;
	$("#delete-title").textContent = `Delete ${KIND_NAMES[node.kind]} ${node.label}?`;
	$("#delete-body").innerHTML = `
		<p class="desc">Moves <code>${esc(where)}</code> into <code>${TRASH}</code>, which git ignores. To undo, move it back.</p>
		${refs.length
			? `<h3>Referenced on ${plural(refs.length, "line")} in ${plural(usedBy.length, "item")}</h3>
			   <p class="desc">These lines stay as they are. Fix them from the Problems list afterwards.</p>
			   <div class="refs">${refs.map((o) => `<div class="occ"><code>${esc(o.file)}:${o.line}</code><div>${esc(o.text)}</div></div>`).join("")}</div>`
			: `<p class="desc">Nothing in Mission Control refers to it.</p>`}`;
	$("#delete-error").textContent = "";
	$("#delete-dialog").showModal();
}

$("#delete-dialog form").addEventListener("submit", async (evt) => {
	if (evt.submitter?.value !== "delete") return;
	evt.preventDefault();
	const node = pendingDelete;
	const ownsOpenFile = editor.path && node.files.includes(editor.path);
	if (ownsOpenFile && isDirty() && !confirm(`Discard unsaved changes to ${editor.path}?`)) return;
	const res = await fetch(`/api/items?id=${encodeURIComponent(node.id)}`, { method: "DELETE" });
	const out = await res.json();
	if (!res.ok) return ($("#delete-error").textContent = out.error);
	$("#delete-dialog").close();
	if (ownsOpenFile) Object.assign(editor, { path: null, hash: null, original: "", editable: false });
	select(null);
	await refresh();
	showToast(`Moved to ${out.trashed}.`);
});

function showToast(text) {
	const toast = $("#toast");
	toast.textContent = text;
	toast.hidden = false;
	clearTimeout(showToast.timer);
	showToast.timer = setTimeout(() => (toast.hidden = true), 7000);
}

const exportForm = $("#export-form");
const pickedIds = () => [...$("#export-list").querySelectorAll("input:checked")].map((i) => i.value);
let exportPreviewSeq = 0;

async function updateExportSummary() {
	const selection = exportForm.scope.value === "selection";
	$("#export-pick").hidden = !selection;
	const ids = selection ? pickedIds() : [];
	$("#export-download").disabled = selection && ids.length === 0;
	if (selection && ids.length === 0) return ($("#export-summary").textContent = "Tick at least one item.");
	const seq = ++exportPreviewSeq;
	const res = await fetch("/api/export/preview", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ ids, withDeps: exportForm.withDeps.checked }),
	});
	const out = await res.json();
	if (seq !== exportPreviewSeq) return;
	if (!selection) return ($("#export-summary").textContent = `Everything: ${plural(out.files, "file")}, AGENTS.md included.`);
	const deps = out.items.filter((i) => i.dependency).map((i) => nodeById(i.id)?.label ?? i.id);
	const parts = [`${ids.length} picked`];
	if (deps.length) parts.push(`${deps.length} they reference (${deps.join(", ")})`);
	$("#export-summary").textContent = `${parts.join(", plus ")}. ${plural(out.files, "file")} in total.`;
}

function openExport() {
	exportForm.reset();
	$("#export-list").innerHTML = COLUMNS.flat()
		.filter(({ kind }) => kind !== "role" && kind !== "command")
		.map(({ title, kind }) => `<h4>${title}</h4>` + membersOf(kind).map((n) => `<label class="check"><input type="checkbox" value="${esc(n.id)}"${n.id === state.selected ? " checked" : ""}> ${esc(n.label)}</label>`).join(""))
		.join("");
	if ($("#export-list").querySelector("input:checked")) exportForm.scope.value = "selection";
	$("#export-filter").value = "";
	updateExportSummary();
	$("#export-dialog").showModal();
}

$("#export-open").addEventListener("click", openExport);
exportForm.addEventListener("change", updateExportSummary);
$("#export-filter").addEventListener("input", (evt) => {
	const q = evt.target.value.trim().toLowerCase();
	$("#export-list").querySelectorAll("label").forEach((l) => (l.hidden = Boolean(q) && !l.textContent.toLowerCase().includes(q)));
});
exportForm.addEventListener("submit", (evt) => {
	if (evt.submitter?.value !== "export") return;
	const ids = exportForm.scope.value === "selection" ? pickedIds() : [];
	const link = document.createElement("a");
	link.href = `/api/export?ids=${encodeURIComponent(ids.join(","))}&deps=${exportForm.withDeps.checked ? 1 : 0}`;
	link.click();
});

const importForm = $("#import-form");
let importToken = null;

function resetImportPlan() {
	importToken = null;
	$("#import-apply").disabled = true;
	$("#import-plan").innerHTML = "";
	$("#import-error").textContent = "";
}

function syncImportForm() {
	const from = importForm.from.value;
	importForm.querySelectorAll("[data-from]").forEach((el) => (el.hidden = el.dataset.from !== from));
}

async function openImport() {
	importForm.reset();
	resetImportPlan();
	const backups = await (await fetch("/api/backups")).json();
	importForm.backup.innerHTML = backups.length
		? backups.map((b) => `<option value="${esc(b.name)}">${esc(b.name.replace(/\.zip$/, ""))} (${Math.round(b.bytes / 1024)} KB)</option>`).join("")
		: `<option value="">No backups yet. One is saved before every import.</option>`;
	syncImportForm();
	$("#import-dialog").showModal();
}

function itemName(id) {
	if (id === "file:AGENTS.md") return "AGENTS.md (CAPCOM steps)";
	const node = nodeById(id);
	if (node) return `${node.label} (${KIND_NAMES[node.kind]})`;
	const [kind, name] = id.split(":");
	return `${name} (${KIND_NAMES[kind] ?? kind})`;
}

function renderPlan(out) {
	const groups = { added: [], changed: [], deleted: [] };
	let unchanged = 0;
	for (const item of out.plan) {
		if (item.status === "unchanged") unchanged++;
		else groups[item.status].push(item.id);
	}
	const section = (status, title) =>
		groups[status].length ? `<h3 class="${status}">${title} (${groups[status].length})</h3><ul class="${status}">${groups[status].map((id) => `<li>${esc(itemName(id))}</li>`).join("")}</ul>` : "";
	const nothing = !groups.added.length && !groups.changed.length && !groups.deleted.length;
	const matching = unchanged ? ` ${plural(unchanged, "item")} already match.` : "";
	$("#import-plan").innerHTML = `<div class="plan">
		<p class="desc">From <strong>${esc(out.source)}</strong>, ${out.scope === "full" ? "an everything" : "a selection"} export.${matching}</p>
		${nothing ? `<p class="desc">Nothing would change.</p>` : section("added", "Adds") + section("changed", "Changes") + section("deleted", "Deletes")}
	</div>`;
	return nothing;
}

async function previewImport() {
	let request;
	if (importForm.from.value === "zip") {
		const file = importForm.file.files[0];
		if (!file) return ($("#import-error").textContent = "Choose a .zip file first.");
		request = fetch(`/api/import/stage?name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "content-type": "application/zip" }, body: file });
	} else {
		if (!importForm.backup.value) return ($("#import-error").textContent = "There are no backups yet.");
		request = fetch("/api/import/stage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ backup: importForm.backup.value }) });
	}
	$("#import-preview").disabled = true;
	$("#import-plan").innerHTML = `<p class="desc">Reading…</p>`;
	try {
		const res = await request;
		const out = await res.json();
		if (!res.ok) {
			$("#import-plan").innerHTML = "";
			$("#import-error").textContent = out.error;
			return;
		}
		const nothing = renderPlan(out);
		importToken = out.token;
		$("#import-apply").disabled = nothing;
	} finally {
		$("#import-preview").disabled = false;
	}
}

async function applyImport() {
	if (!importToken) return;
	if (isDirty() && !confirm(`You have unsaved changes to ${editor.path}. Importing may overwrite that file. Continue?`)) return;
	$("#import-apply").disabled = true;
	const res = await fetch("/api/import/apply", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: importToken }) });
	const out = await res.json();
	importToken = null;
	if (!res.ok) return ($("#import-error").textContent = out.error);
	$("#import-dialog").close();
	if (out.plan.some((i) => i.id === state.selected && i.status === "deleted")) select(null);
	await refresh();
	showToast(`Imported: ${plural(out.written, "file")} written, ${out.deleted} deleted. The previous files are saved as ${out.backup}.`);
}

$("#import-open").addEventListener("click", openImport);
importForm.addEventListener("change", (evt) => {
	if (evt.target.name === "from") syncImportForm();
	resetImportPlan();
});
importForm.addEventListener("submit", (evt) => {
	const action = evt.submitter?.value;
	if (action !== "preview" && action !== "apply") return;
	evt.preventDefault();
	$("#import-error").textContent = "";
	if (action === "preview") previewImport();
	else applyImport();
});

const events = new EventSource("/api/events");
let refreshTimer;
events.addEventListener("change", () => {
	clearTimeout(refreshTimer);
	refreshTimer = setTimeout(refresh, 100);
});
events.onopen = () => $("#live").classList.remove("offline");
events.onerror = () => $("#live").classList.add("offline");

refresh().then(() => {
	const id = decodeURIComponent(location.hash.slice(1));
	if (nodeById(id)) select(id);
});
