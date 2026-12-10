import { createVoiceSession, runVoiceTool, voiceStatus } from "/items.js";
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

const state = {
	configured: false,
	voices: ["Charon", "Fenrir", "Kore", "Aoede", "Puck"],
	voice: localStorage.getItem("mc.voice") || "Charon",
	phase: "idle",
	muted: false,
	speaking: false,
	level: 0,
	toolNote: "",
	userLine: "",
	capcomLine: "",
	error: "",
	uiContext: "Skyport map overview",
	ws: null,
	stream: null,
	capCtx: null,
	playCtx: null,
	workletUrl: null,
	nextPlay: 0,
	sources: new Set(),
};

const hud = () => document.querySelector("#sky-voice");
const btn = () => document.querySelector("#sky-radio");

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
		render();
	}
}

function playPcm(b64, mimeType) {
	if (!state.playCtx) return;
	const rateMatch = /rate=(\d+)/.exec(mimeType || "");
	const rate = rateMatch ? Number(rateMatch[1]) : 24000;
	const bytes = fromBase64(b64);
	const samples = bytes.byteLength >> 1;
	if (!samples) return;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const float32 = new Float32Array(samples);
	for (let i = 0; i < samples; i++) float32[i] = view.getInt16(i * 2, true) / 32768;
	const buf = state.playCtx.createBuffer(1, samples, rate);
	buf.copyToChannel(float32, 0);
	const src = state.playCtx.createBufferSource();
	src.buffer = buf;
	src.connect(state.playCtx.destination);
	const now = state.playCtx.currentTime;
	const start = Math.max(now + 0.02, state.nextPlay);
	state.nextPlay = start + buf.duration;
	state.sources.add(src);
	if (!state.speaking) {
		state.speaking = true;
		render();
	}
	src.onended = () => {
		state.sources.delete(src);
		if (state.sources.size === 0 && state.speaking) {
			state.speaking = false;
			render();
		}
	};
	src.start(start);
}

async function handleToolCalls(calls) {
	const responses = [];
	for (const fc of calls) {
		state.toolNote = fc.name;
		render();
		try {
			if (fc.name === "focus_ui") {
				window.dispatchEvent(new CustomEvent("skyport:voice-ui", { detail: fc.args ?? {} }));
				responses.push({ id: fc.id, name: fc.name, response: { result: { ok: true, focused: fc.args ?? {} } } });
			} else {
				const out = await runVoiceTool(fc.name, fc.args ?? {});
				const result = out.ok ? out.result : { error: out.error || "Tool failed" };
				if (out.ok && ["launch_mission", "start_commissioning", "answer_hold"].includes(fc.name) && !result?.needsConfirmation) {
					window.dispatchEvent(new Event("skyport:voice-refresh"));
				}
				responses.push({ id: fc.id, name: fc.name, response: { result } });
			}
		} catch (error) {
			responses.push({ id: fc.id, name: fc.name, response: { result: { error: error.message } } });
		}
	}
	state.toolNote = "";
	render();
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
		render();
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
		render();
	}
	if (sc.outputTranscription?.text) {
		state.capcomLine = `${state.capcomLine}${sc.outputTranscription.text}`.slice(-280);
		render();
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
				render();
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
	render();
	setTimeout(() => {
		if (state.toolNote === "View sent") {
			state.toolNote = "";
			render();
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
	render();
}

async function startVoice() {
	if (state.phase !== "idle") return teardown();
	if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
		state.error = "Browser mic access requires http://localhost:4478 (or HTTPS).";
		render();
		return;
	}
	state.phase = "connecting";
	state.error = "";
	state.userLine = "";
	state.capcomLine = "";
	render();
	try {
		const playCtx = new AudioContext({ sampleRate: 24000 });
		await playCtx.resume();
		state.playCtx = playCtx;

		const stream = await navigator.mediaDevices.getUserMedia({
			audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
		});
		state.stream = stream;

		const session = await createVoiceSession({ voice: state.voice, uiContext: state.uiContext });
		if (!session.ok) throw new Error(session.error || "Couldn't start voice session");
		if (Array.isArray(session.voices)) state.voices = session.voices;

		const capCtx = new AudioContext();
		await capCtx.resume();
		state.capCtx = capCtx;
		const blob = new Blob([WORKLET_CODE], { type: "application/javascript" });
		state.workletUrl = URL.createObjectURL(blob);
		await capCtx.audioWorklet.addModule(state.workletUrl);
		const srcNode = capCtx.createMediaStreamSource(stream);
		const proc = new AudioWorkletNode(capCtx, "pcm-capture");
		const sink = capCtx.createGain();
		sink.gain.value = 0;
		srcNode.connect(proc);
		proc.connect(sink);
		sink.connect(capCtx.destination);

		const ws = new WebSocket(session.wsUrl);
		state.ws = ws;

		proc.port.onmessage = (e) => {
			state.level = state.muted ? 0 : Math.min(1, (e.data.rms ?? 0) * 6);
			const meter = hud()?.querySelector(".v-meter i");
			if (meter) meter.style.transform = `scaleX(${(0.08 + state.level * 0.92).toFixed(2)})`;
			if (state.muted || state.phase !== "live" || ws.readyState !== WebSocket.OPEN) return;
			ws.send(JSON.stringify({
				realtimeInput: {
					audio: { mimeType: "audio/pcm;rate=16000", data: toBase64(e.data.pcm) },
				},
			}));
		};

		ws.onopen = () => {
			ws.send(JSON.stringify({
				setup: {
					model: session.model,
					generationConfig: {
						responseModalities: ["AUDIO"],
						speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: session.voice } } },
					},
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

function toggleMute() {
	if (state.phase !== "live") return;
	state.muted = !state.muted;
	if (state.muted) state.level = 0;
	render();
}

function pickVoice(next) {
	state.voice = next;
	localStorage.setItem("mc.voice", next);
	if (state.phase === "live") {
		teardown();
		startVoice();
	} else render();
}

function render() {
	const b = btn();
	if (b) {
		b.classList.toggle("on", state.phase === "live" || state.phase === "connecting");
		b.setAttribute("aria-pressed", String(state.phase === "live" || state.phase === "connecting"));
		b.title = state.configured ? "CAPCOM Voice Loop (Gemini Live)" : "CAPCOM Voice Loop (set GEMINI_API_KEY)";
		b.textContent = state.phase === "connecting" ? "Radio…" : state.phase === "live" ? (state.muted ? "Radio (Muted)" : "Radio Live") : "CAPCOM Radio";
	}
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
				? "Connecting CAPCOM Radio…"
				: state.speaking
					? "CAPCOM speaking"
					: state.muted
						? "Mic muted"
						: "Listening on CAPCOM loop";
	const lines = [
		state.userLine ? `<p class="v-line you"><b>You</b> ${esc(state.userLine)}</p>` : "",
		state.capcomLine ? `<p class="v-line cap"><b>CAPCOM</b> ${esc(state.capcomLine)}</p>` : "",
	].filter(Boolean).join("");
	el.className = `voice-hud ${tone}`;
	el.innerHTML = `<div class="v-bar">
		<span class="v-dot"></span>
		<b class="v-state">${esc(label)}</b>
		${state.phase === "live" ? `<span class="v-meter" aria-hidden="true"><i></i></span>` : ""}
		<div class="v-acts">
			${state.phase === "live" ? `<button type="button" data-v="mute" aria-pressed="${state.muted}">${state.muted ? "Unmute" : "Mute"}</button><button type="button" data-v="snap" title="Share current map snapshot">View</button>` : ""}
			<select data-v="voice" aria-label="CAPCOM Voice">${state.voices.map((v) => `<option value="${esc(v)}"${v === state.voice ? " selected" : ""}>${esc(v)}</option>`).join("")}</select>
			<button type="button" class="v-end" data-v="end">${state.phase === "idle" ? "Dismiss" : "End"}</button>
		</div>
	</div>${lines ? `<div class="v-caps">${lines}</div>` : ""}`;
}

document.addEventListener("click", (e) => {
	if (e.target.closest("#sky-radio")) return startVoice();
	const act = e.target.closest("#sky-voice [data-v]");
	if (!act) return;
	if (act.dataset.v === "mute") toggleMute();
	else if (act.dataset.v === "snap") sendCurrentView();
	else if (act.dataset.v === "end") teardown();
});

document.addEventListener("change", (e) => {
	const sel = e.target.closest('#sky-voice select[data-v="voice"]');
	if (sel) pickVoice(sel.value);
});

window.addEventListener("keydown", (e) => {
	if (state.phase !== "live" || e.ctrlKey || e.metaKey || e.altKey || e.target.matches?.("input, textarea, select")) return;
	if (e.key === "m") toggleMute();
});

window.addEventListener("skyport:context", (e) => sendContextUpdate(String(e.detail ?? "")));
window.addEventListener("pagehide", () => teardown());

voiceStatus().then((s) => {
	if (s.ok) {
		state.configured = Boolean(s.configured);
		if (Array.isArray(s.voices) && s.voices.length) state.voices = s.voices;
	}
	render();
}).catch(() => render());
