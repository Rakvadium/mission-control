import { createVoiceSession, runVoiceTool, sampleVoice, voiceStatus } from "/items.js";
import { esc } from "/skyport-core.js";

const WORKLET_CODE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
	constructor() {
		super();
		this.buf = [];
		this.target = 16000;
		this.phase = 0;
	}
	process(inputs) {
		const ch = inputs[0]?.[0];
		if (!ch || !ch.length) return true;
		const ratio = sampleRate / this.target;
		let sum = 0;
		for (let i = 0; i < ch.length; i++) sum += ch[i] * ch[i];
		const rms = Math.sqrt(sum / ch.length);
		while (this.phase < ch.length) {
			const idx = Math.floor(this.phase);
			const frac = this.phase - idx;
			const a = ch[idx] ?? 0;
			const b = ch[Math.min(idx + 1, ch.length - 1)] ?? a;
			const s = Math.max(-1, Math.min(1, a + (b - a) * frac));
			this.buf.push(s < 0 ? Math.round(s * 32768) : Math.round(s * 32767));
			this.phase += ratio;
		}
		this.phase -= ch.length;
		if (this.buf.length >= 2048) {
			const pcm = new Int16Array(this.buf.splice(0, 2048));
			this.port.postMessage({ pcm: pcm.buffer, rms }, [pcm.buffer]);
		}
		return true;
	}
}
registerProcessor("pcm-capture", PcmCaptureProcessor);
`;

const DEFAULT_PREFS = {
	voice: "Charon",
	model: "models/gemini-4-live",
	deviceId: "",
	volume: 0.9,
	echoCancellation: true,
	noiseSuppression: true,
	autoGainControl: true,
	startSensitivity: "DEFAULT",
	endSensitivity: "DEFAULT",
	silenceMs: 500,
	captions: true,
	autoFocus: true,
	persona: "",
};

function loadPrefs() {
	try {
		const raw = JSON.parse(localStorage.getItem("mc.voice.prefs") || "{}");
		const legacyVoice = localStorage.getItem("mc.voice");
		return { ...DEFAULT_PREFS, ...(legacyVoice ? { voice: legacyVoice } : {}), ...(raw && typeof raw === "object" ? raw : {}) };
	} catch {
		return { ...DEFAULT_PREFS };
	}
}

function savePrefs(prefs) {
	try {
		localStorage.setItem("mc.voice.prefs", JSON.stringify(prefs));
	} catch {
	}
}

const state = {
	configured: false,
	voices: [
		{ name: "Charon", style: "Informative, calm" },
		{ name: "Fenrir", style: "Crisp, energetic" },
		{ name: "Kore", style: "Firm, clear" },
		{ name: "Aoede", style: "Warm, conversational" },
		{ name: "Puck", style: "Upbeat, lively" },
	],
	models: [{ id: "models/gemini-4-live", label: "Gemini 4 Live (default)" }],
	mics: [],
	prefs: loadPrefs(),
	settingsOpen: false,
	sampling: "",
	sampleError: "",
	phase: "idle",
	muted: false,
	speaking: false,
	level: 0,
	toolNote: "",
	outbox: "",
	userLine: "",
	capcomLine: "",
	error: "",
	uiContext: "Skyport map overview",
	ws: null,
	stream: null,
	capCtx: null,
	playCtx: null,
	gainNode: null,
	sampleCtx: null,
	sampleSrc: null,
	workletUrl: null,
	nextPlay: 0,
	sources: new Set(),
};

const hud = () => document.querySelector("#sky-voice");
const panel = () => document.querySelector("#sky-voice-panel");
const btn = () => document.querySelector("#sky-radio");
const cfgBtn = () => document.querySelector("#sky-radio-cfg");

function toBase64(buffer) {
	const bytes = new Uint8Array(buffer);
	let bin = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(bin);
}

function fromBase64(b64) {
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function pcmToBuffer(ctx, b64, mimeType) {
	const rateMatch = /rate=(\d+)/.exec(mimeType || "");
	const rate = rateMatch ? Number(rateMatch[1]) : 24000;
	const bytes = fromBase64(b64);
	const samples = bytes.byteLength >> 1;
	if (!samples) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const float32 = new Float32Array(samples);
	for (let i = 0; i < samples; i++) float32[i] = view.getInt16(i * 2, true) / 32768;
	const buf = ctx.createBuffer(1, samples, rate);
	buf.copyToChannel(float32, 0);
	return buf;
}

function stopPlayback() {
	for (const src of state.sources) {
		try {
			src.stop();
		} catch {
		}
	}
	state.sources.clear();
	state.nextPlay = 0;
	if (state.speaking) {
		state.speaking = false;
		renderHud();
	}
}

function playPcm(b64, mimeType) {
	if (!state.playCtx || !state.gainNode) return;
	const buf = pcmToBuffer(state.playCtx, b64, mimeType);
	if (!buf) return;
	const src = state.playCtx.createBufferSource();
	src.buffer = buf;
	src.connect(state.gainNode);
	const now = state.playCtx.currentTime;
	const start = Math.max(now + 0.02, state.nextPlay);
	state.nextPlay = start + buf.duration;
	state.sources.add(src);
	if (!state.speaking) {
		state.speaking = true;
		renderHud();
	}
	src.onended = () => {
		state.sources.delete(src);
		if (state.sources.size === 0 && state.speaking) {
			state.speaking = false;
			renderHud();
		}
	};
	src.start(start);
}

async function previewVoice(voiceName) {
	if (state.sampleSrc) {
		try {
			state.sampleSrc.stop();
		} catch {
		}
		state.sampleSrc = null;
	}
	state.sampling = voiceName;
	state.sampleError = "";
	renderPanel();
	try {
		const ctx = state.sampleCtx ?? new AudioContext({ sampleRate: 24000 });
		state.sampleCtx = ctx;
		await ctx.resume();
		const out = await sampleVoice(voiceName);
		if (!out.ok) throw new Error(out.error || "Couldn't preview voice");
		const buf = pcmToBuffer(ctx, out.data, out.mimeType);
		if (!buf) throw new Error("Empty audio sample");
		const gain = ctx.createGain();
		gain.gain.value = state.prefs.volume;
		const src = ctx.createBufferSource();
		src.buffer = buf;
		src.connect(gain);
		gain.connect(ctx.destination);
		state.sampleSrc = src;
		src.onended = () => {
			if (state.sampleSrc === src) state.sampleSrc = null;
			if (state.sampling === voiceName) {
				state.sampling = "";
				renderPanel();
			}
		};
		src.start();
	} catch (error) {
		state.sampling = "";
		state.sampleError = error.message || "Couldn't play voice sample";
		renderPanel();
	}
}

async function refreshMics() {
	if (!navigator.mediaDevices?.enumerateDevices) return;
	try {
		const devices = await navigator.mediaDevices.enumerateDevices();
		state.mics = devices
			.filter((d) => d.kind === "audioinput")
			.map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Microphone ${i + 1}` }));
		renderPanel();
	} catch {
	}
}

async function handleToolCalls(calls) {
	const responses = [];
	for (const fc of calls) {
		state.toolNote = fc.name;
		renderHud();
		try {
			if (fc.name === "focus_ui") {
				if (state.prefs.autoFocus) {
					window.dispatchEvent(new CustomEvent("skyport:voice-ui", { detail: fc.args ?? {} }));
				}
				responses.push({ id: fc.id, name: fc.name, response: { result: { ok: true, focused: state.prefs.autoFocus ? fc.args ?? {} : "disabled" } } });
			} else {
				const out = await runVoiceTool(fc.name, fc.args ?? {});
				const result = out.ok ? out.result : { error: out.error || "Tool failed" };
				if (out.ok && ["launch_mission", "start_commissioning", "answer_hold", "start_refit", "iterate_refit", "undo_refit", "verify_and_pr_refit", "finish_refit"].includes(fc.name) && !result?.needsConfirmation) {
					window.dispatchEvent(new Event("skyport:voice-refresh"));
					if (fc.name === "launch_mission" && result?.missionId && state.prefs.autoFocus) {
						setTimeout(() => window.dispatchEvent(new CustomEvent("skyport:voice-ui", { detail: { type: "mission", id: result.missionId } })), 900);
					}
					if (["start_refit", "iterate_refit", "verify_and_pr_refit"].includes(fc.name) && state.prefs.autoFocus) {
						setTimeout(() => window.dispatchEvent(new CustomEvent("skyport:voice-ui", { detail: { type: "refit" } })), 300);
					}
				}
				responses.push({ id: fc.id, name: fc.name, response: { result } });
			}
		} catch (error) {
			responses.push({ id: fc.id, name: fc.name, response: { result: { error: error.message } } });
		}
	}
	state.toolNote = "";
	renderHud();
	if (state.ws && state.ws.readyState === WebSocket.OPEN) {
		state.ws.send(JSON.stringify({ toolResponse: { functionResponses: responses } }));
	}
}

async function onSocketMessage(evt) {
	let text;
	if (typeof evt.data === "string") text = evt.data;
	else if (evt.data instanceof Blob) text = await evt.data.text();
	else return;
	let msg;
	try {
		msg = JSON.parse(text);
	} catch {
		return;
	}
	if (msg.setupComplete) {
		state.phase = "live";
		state.error = "";
		if (state.outbox) sendText(state.outbox);
		state.outbox = "";
		renderHud();
		return;
	}
	if (msg.toolCall?.functionCalls?.length) {
		handleToolCalls(msg.toolCall.functionCalls);
		return;
	}
	const sc = msg.serverContent;
	if (!sc) return;
	if (sc.interrupted) stopPlayback();
	if (sc.inputTranscription?.text) {
		state.userLine = `${state.userLine}${sc.inputTranscription.text}`.slice(-220);
		renderHud();
	}
	if (sc.outputTranscription?.text) {
		state.capcomLine = `${state.capcomLine}${sc.outputTranscription.text}`.slice(-280);
		renderHud();
	}
	for (const part of sc.modelTurn?.parts ?? []) {
		if (part.inlineData?.data && String(part.inlineData.mimeType ?? "").startsWith("audio/pcm")) {
			playPcm(part.inlineData.data, part.inlineData.mimeType);
		}
	}
	if (sc.turnComplete) {
		setTimeout(() => {
			if (!state.speaking) {
				state.userLine = "";
				renderHud();
			}
		}, 4500);
	}
}

function sendContextUpdate(detail) {
	state.uiContext = detail;
	if (state.phase !== "live" || !state.ws || state.ws.readyState !== WebSocket.OPEN) return;
	state.ws.send(JSON.stringify({
		clientContent: {
			turns: [{ role: "user", parts: [{ text: `[Skyport screen update] ${detail}` }] }],
			turnComplete: false,
		},
	}));
}

function sendCurrentView() {
	if (state.phase !== "live" || !state.ws || state.ws.readyState !== WebSocket.OPEN) return;
	const canvas = document.querySelector("#sky-gl");
	if (canvas instanceof HTMLCanvasElement) {
		try {
			const dataUrl = canvas.toDataURL("image/jpeg", 0.7);
			const b64 = dataUrl.split(",")[1];
			if (b64) {
				state.ws.send(JSON.stringify({
					realtimeInput: { video: { mimeType: "image/jpeg", data: b64 } },
				}));
			}
		} catch {
		}
	}
	sendContextUpdate(`${state.uiContext} (snapshot shared)`);
	state.toolNote = "View sent";
	renderHud();
	setTimeout(() => {
		if (state.toolNote === "View sent") {
			state.toolNote = "";
			renderHud();
		}
	}, 1800);
}

function teardown(err = "") {
	stopPlayback();
	if (state.ws) {
		try {
			state.ws.onclose = null;
			state.ws.onerror = null;
			state.ws.close();
		} catch {
		}
		state.ws = null;
	}
	if (state.stream) {
		state.stream.getTracks().forEach((t) => t.stop());
		state.stream = null;
	}
	if (state.capCtx) {
		state.capCtx.close().catch(() => {});
		state.capCtx = null;
	}
	if (state.playCtx) {
		state.playCtx.close().catch(() => {});
		state.playCtx = null;
	}
	state.gainNode = null;
	if (state.workletUrl) {
		URL.revokeObjectURL(state.workletUrl);
		state.workletUrl = null;
	}
	state.phase = "idle";
	state.muted = false;
	state.speaking = false;
	state.level = 0;
	state.toolNote = "";
	state.error = err;
	const box = document.querySelector("#sky-chat input");
	if (state.outbox && !box.value) box.value = state.outbox;
	state.outbox = "";
	renderHud();
}

function buildVadConfig() {
	const vad = { silenceDurationMs: Number(state.prefs.silenceMs) || 500 };
	if (state.prefs.startSensitivity === "HIGH") vad.startOfSpeechSensitivity = "START_SENSITIVITY_HIGH";
	else if (state.prefs.startSensitivity === "LOW") vad.startOfSpeechSensitivity = "START_SENSITIVITY_LOW";
	if (state.prefs.endSensitivity === "HIGH") vad.endOfSpeechSensitivity = "END_SENSITIVITY_HIGH";
	else if (state.prefs.endSensitivity === "LOW") vad.endOfSpeechSensitivity = "END_SENSITIVITY_LOW";
	return { automaticActivityDetection: vad };
}

async function openMic() {
	if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error("Browser mic access requires http://localhost:4478 (or HTTPS).");
	state.stream = await navigator.mediaDevices.getUserMedia({
		audio: {
			channelCount: 1,
			echoCancellation: state.prefs.echoCancellation,
			noiseSuppression: state.prefs.noiseSuppression,
			autoGainControl: state.prefs.autoGainControl,
			...(state.prefs.deviceId ? { deviceId: { ideal: state.prefs.deviceId } } : {}),
		},
	});
	refreshMics();
	const capCtx = new AudioContext();
	state.capCtx = capCtx;
	await capCtx.resume();
	const blob = new Blob([WORKLET_CODE], { type: "application/javascript" });
	state.workletUrl = URL.createObjectURL(blob);
	await capCtx.audioWorklet.addModule(state.workletUrl);
	const srcNode = capCtx.createMediaStreamSource(state.stream);
	const proc = new AudioWorkletNode(capCtx, "pcm-capture");
	const sink = capCtx.createGain();
	sink.gain.value = 0;
	srcNode.connect(proc);
	proc.connect(sink);
	sink.connect(capCtx.destination);
	proc.port.onmessage = (e) => {
		state.level = state.muted ? 0 : Math.min(1, (e.data.rms ?? 0) * 6);
		const meter = hud()?.querySelector(".v-meter i");
		if (meter) meter.style.transform = `scaleX(${(0.08 + state.level * 0.92).toFixed(2)})`;
		if (state.muted || state.phase !== "live" || state.ws?.readyState !== WebSocket.OPEN) return;
		state.ws.send(JSON.stringify({
			realtimeInput: {
				audio: { mimeType: "audio/pcm;rate=16000", data: toBase64(e.data.pcm) },
			},
		}));
	};
}

async function startVoice(mic = true) {
	state.phase = "connecting";
	state.error = "";
	state.userLine = state.outbox;
	state.capcomLine = "";
	renderHud();
	try {
		const playCtx = new AudioContext({ sampleRate: 24000 });
		await playCtx.resume();
		const gainNode = playCtx.createGain();
		gainNode.gain.value = state.prefs.volume;
		gainNode.connect(playCtx.destination);
		state.playCtx = playCtx;
		state.gainNode = gainNode;

		if (mic) await openMic();

		const session = await createVoiceSession({
			voice: state.prefs.voice,
			model: state.prefs.model,
			persona: state.prefs.persona,
			uiContext: state.uiContext,
		});
		if (!session.ok) throw new Error(session.error || "Couldn't start voice session");
		if (Array.isArray(session.voices)) state.voices = session.voices;
		if (Array.isArray(session.models)) state.models = session.models;

		const ws = new WebSocket(session.wsUrl);
		state.ws = ws;

		ws.onopen = () => {
			ws.send(JSON.stringify({
				setup: {
					model: session.model,
					generationConfig: {
						responseModalities: ["AUDIO"],
						speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: session.voice } } },
					},
					realtimeInputConfig: buildVadConfig(),
					systemInstruction: { parts: [{ text: session.systemInstruction }] },
					tools: session.tools,
					inputAudioTranscription: {},
					outputAudioTranscription: {},
				},
			}));
		};
		ws.onmessage = onSocketMessage;
		ws.onerror = () => teardown("CAPCOM Radio connection error");
		ws.onclose = (e) => {
			if (state.phase !== "idle") teardown(e.reason ? `Radio closed: ${e.reason}` : "");
		};
	} catch (error) {
		teardown(error.message || "Couldn't start CAPCOM Radio");
	}
}

function toggleRadio() {
	if (state.phase === "idle") return startVoice();
	if (state.phase !== "live" || state.stream) return teardown();
	btn().disabled = true;
	openMic()
		.then(renderHud, (error) => teardown(error.message || "Couldn't open the microphone"))
		.finally(() => (btn().disabled = false));
}

function sendText(text) {
	state.ws.send(JSON.stringify({
		clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true },
	}));
}

function sendChat(text) {
	stopPlayback();
	state.userLine = text;
	state.capcomLine = "";
	if (state.phase === "live" && state.ws?.readyState === WebSocket.OPEN) sendText(text);
	else {
		state.outbox = [state.outbox, text].filter(Boolean).join("\n");
		if (state.phase === "idle") return startVoice(false);
	}
	renderHud();
}

function toggleMute() {
	if (state.phase !== "live" || !state.stream) return;
	state.muted = !state.muted;
	if (state.muted) state.level = 0;
	renderHud();
}

function updatePref(patch, restartIfLive = false) {
	state.prefs = { ...state.prefs, ...patch };
	savePrefs(state.prefs);
	if ("volume" in patch && state.gainNode) state.gainNode.gain.value = state.prefs.volume;
	renderPanel();
	renderHud();
	if (restartIfLive && state.phase === "live") {
		const mic = Boolean(state.stream);
		teardown();
		startVoice(mic);
	}
}

function toggleSettings(force) {
	state.settingsOpen = typeof force === "boolean" ? force : !state.settingsOpen;
	if (state.settingsOpen) refreshMics();
	renderPanel();
	renderHud();
}

function renderHud() {
	const b = btn();
	if (b) {
		const on = Boolean(state.stream);
		b.classList.toggle("on", on);
		b.setAttribute("aria-pressed", String(on));
		b.title = state.configured ? "CAPCOM Voice Loop (Gemini Live)" : "CAPCOM Voice Loop (set GEMINI_API_KEY)";
		b.textContent = state.phase === "connecting" ? "Radio…" : on ? (state.muted ? "Radio (Muted)" : "Radio Live") : "CAPCOM Radio";
	}
	const c = cfgBtn();
	if (c) c.setAttribute("aria-pressed", String(state.settingsOpen));
	const el = hud();
	if (!el) return;
	const show = state.phase !== "idle" || Boolean(state.error);
	el.hidden = !show;
	if (!show) return;
	const tone = state.error ? "bad" : state.phase === "connecting" ? "now" : state.speaking ? "ok" : state.muted ? "hold" : "live";
	const label = state.error
		? state.error
		: state.toolNote
			? `CAPCOM · ${state.toolNote}`
			: state.phase === "connecting"
				? "Connecting to CAPCOM…"
				: state.speaking
					? "CAPCOM speaking"
					: state.muted
						? "Mic muted"
						: `CAPCOM · ${state.prefs.voice}`;
	const lines = state.prefs.captions
		? [
			state.userLine ? `<p class="v-line you"><b>You</b> ${esc(state.userLine)}</p>` : "",
			state.capcomLine ? `<p class="v-line cap"><b>CAPCOM</b> ${esc(state.capcomLine)}</p>` : "",
		].filter(Boolean).join("")
		: "";
	el.className = `voice-hud ${tone}`;
	el.innerHTML = `<div class="v-bar">
		<span class="v-dot"></span>
		<b class="v-state">${esc(label)}</b>
		${state.stream ? `<span class="v-meter" aria-hidden="true"><i></i></span>` : ""}
		<div class="v-acts">
			${state.phase === "live" && state.stream ? `<button type="button" data-v="mute" aria-pressed="${state.muted}">${state.muted ? "Unmute" : "Mute"}</button>` : ""}${state.phase === "live" ? `<button type="button" data-v="snap" title="Share current map snapshot">View</button>` : ""}
			<button type="button" class="v-end" data-v="end">${state.phase === "idle" ? "Dismiss" : "End"}</button>
		</div>
	</div>${lines ? `<div class="v-caps">${lines}</div>` : ""}`;
}

function renderPanel() {
	const el = panel();
	if (!el) return;
	el.hidden = !state.settingsOpen;
	if (!state.settingsOpen) return;
	const p = state.prefs;
	const voiceCards = state.voices.map((v) => {
		const picked = v.name === p.voice;
		const busy = state.sampling === v.name;
		return `<div class="vp-voice${picked ? " on" : ""}">
			<button type="button" class="vp-pick" data-vp-pick="${esc(v.name)}" aria-pressed="${picked}"><b>${esc(v.name)}</b><span>${esc(v.style)}</span></button>
			<button type="button" class="vp-play" data-vp-sample="${esc(v.name)}"${busy ? " disabled" : ""} title="Preview ${esc(v.name)}">${busy ? "…" : "▶"}</button>
		</div>`;
	}).join("");
	const micOpts = `<option value="">System default</option>${state.mics.map((m) => `<option value="${esc(m.deviceId)}"${m.deviceId === p.deviceId ? " selected" : ""}>${esc(m.label)}</option>`).join("")}`;
	const sensOpts = (cur) => [["DEFAULT", "Default"], ["HIGH", "High (more responsive)"], ["LOW", "Low (fewer false triggers)"]].map(([v, l]) => `<option value="${v}"${v === cur ? " selected" : ""}>${l}</option>`).join("");
	el.innerHTML = `<div class="vp-hd">
			<div><h2>CAPCOM Radio Settings</h2><p class="hint2">${state.configured ? "Gemini Live ready. Preview any voice to hear \"This is CAPCOM speaking.\"" : "Set GEMINI_API_KEY or ~/.mission-control/gemini.key to enable Radio."}</p></div>
			<button type="button" class="vp-x" data-vp-close aria-label="Close">✕</button>
		</div>
		<div class="vp-body">
			<section>
				<h3>Voice</h3>
				${state.sampleError ? `<p class="problem">${esc(state.sampleError)}</p>` : ""}
				<div class="vp-grid">${voiceCards}</div>
			</section>
			<section>
				<h3>Model &amp; Audio</h3>
				<label class="fld"><b>Live model</b><select data-vp="model">${state.models.map((m) => `<option value="${esc(m.id)}"${m.id === p.model ? " selected" : ""}>${esc(m.label)}</option>`).join("")}</select></label>
				<label class="fld"><b>Output volume (${Math.round(p.volume * 100)}%)</b><input type="range" min="0" max="1" step="0.05" value="${p.volume}" data-vp="volume"></label>
				<label class="fld"><b>Microphone</b><select data-vp="deviceId">${micOpts}</select></label>
				<div class="vp-ticks">
					<label><input type="checkbox" data-vp-bool="echoCancellation"${p.echoCancellation ? " checked" : ""}> Echo cancellation</label>
					<label><input type="checkbox" data-vp-bool="noiseSuppression"${p.noiseSuppression ? " checked" : ""}> Noise suppression</label>
					<label><input type="checkbox" data-vp-bool="autoGainControl"${p.autoGainControl ? " checked" : ""}> Auto gain</label>
				</div>
			</section>
			<section>
				<h3>Turn Detection (VAD)</h3>
				<div class="two">
					<label class="fld"><b>Start sensitivity</b><select data-vp="startSensitivity">${sensOpts(p.startSensitivity)}</select></label>
					<label class="fld"><b>End sensitivity</b><select data-vp="endSensitivity">${sensOpts(p.endSensitivity)}</select></label>
				</div>
				<label class="fld"><b>Pause before CAPCOM replies (${p.silenceMs}ms)</b><input type="range" min="250" max="1500" step="50" value="${p.silenceMs}" data-vp="silenceMs"></label>
			</section>
			<section>
				<h3>Interface &amp; Cadence</h3>
				<div class="vp-ticks">
					<label><input type="checkbox" data-vp-bool="captions"${p.captions ? " checked" : ""}> Show live captions</label>
					<label><input type="checkbox" data-vp-bool="autoFocus"${p.autoFocus ? " checked" : ""}> Auto-open cards when CAPCOM mentions them</label>
				</div>
				<label class="fld"><b>Style / cadence note (optional)</b><input type="text" data-vp="persona" value="${esc(p.persona)}" placeholder="e.g. Crisp Apollo Flight Control, super brief" autocomplete="off"></label>
			</section>
		</div>
		<div class="vp-ft">
			<button type="button" class="btn ghost" data-vp-reset>Reset defaults</button>
			<button type="button" class="btn primary" data-vp-go>${state.phase === "live" ? "Reconnect with settings" : "Start CAPCOM Radio"}</button>
		</div>`;
}

document.addEventListener("click", (e) => {
	if (e.target.closest("#sky-radio")) return toggleRadio();
	if (e.target.closest("#sky-radio-cfg")) return toggleSettings();
	const act = e.target.closest("#sky-voice [data-v]");
	if (act) {
		if (act.dataset.v === "mute") toggleMute();
		else if (act.dataset.v === "snap") sendCurrentView();
		else if (act.dataset.v === "end") teardown();
		return;
	}
	if (e.target.closest("[data-vp-close]")) return toggleSettings(false);
	if (e.target.closest("[data-vp-reset]")) return updatePref({ ...DEFAULT_PREFS }, true);
	if (e.target.closest("[data-vp-go]")) {
		toggleSettings(false);
		if (state.phase !== "idle") teardown();
		return startVoice();
	}
	const pick = e.target.closest("[data-vp-pick]");
	if (pick) return updatePref({ voice: pick.dataset.vpPick }, true);
	const samp = e.target.closest("[data-vp-sample]");
	if (samp) return previewVoice(samp.dataset.vpSample);
});

document.addEventListener("submit", (e) => {
	if (!e.target.matches("#sky-chat")) return;
	e.preventDefault();
	const text = e.target.elements.text.value.trim();
	e.target.reset();
	if (text) sendChat(text);
});

document.addEventListener("input", (e) => {
	const t = e.target;
	if (!t.closest?.("#sky-voice-panel")) return;
	if (t.dataset.vp === "volume") {
		updatePref({ volume: Number(t.value) }, false);
	} else if (t.dataset.vp === "silenceMs") {
		updatePref({ silenceMs: Number(t.value) }, false);
	} else if (t.dataset.vp === "persona") {
		state.prefs = { ...state.prefs, persona: t.value };
		savePrefs(state.prefs);
	}
});

document.addEventListener("change", (e) => {
	const t = e.target;
	if (!t.closest?.("#sky-voice-panel")) return;
	if (t.dataset.vpBool) {
		const restart = ["echoCancellation", "noiseSuppression", "autoGainControl"].includes(t.dataset.vpBool);
		updatePref({ [t.dataset.vpBool]: t.checked }, restart);
	} else if (t.dataset.vp && !["volume", "silenceMs", "persona"].includes(t.dataset.vp)) {
		updatePref({ [t.dataset.vp]: t.value }, true);
	}
});

window.addEventListener("keydown", (e) => {
	if (e.key === "Escape" && state.settingsOpen) return toggleSettings(false);
	if (state.phase !== "live" || e.ctrlKey || e.metaKey || e.altKey || e.target.matches?.("input, textarea, select")) return;
	if (e.key === "m") toggleMute();
});

window.addEventListener("skyport:context", (e) => sendContextUpdate(String(e.detail ?? "")));
window.addEventListener("pagehide", () => teardown());

voiceStatus().then((s) => {
	if (s.ok) {
		state.configured = Boolean(s.configured);
		if (Array.isArray(s.voices) && s.voices.length) state.voices = s.voices;
		if (Array.isArray(s.models) && s.models.length) state.models = s.models;
	}
	renderHud();
	renderPanel();
}).catch(() => renderHud());
