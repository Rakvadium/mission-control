import * as T from "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js";
import { clamp, esc, flightPose, hash, layout, mix, REDUCED, sectorsOf, SINP, PITCH, smooth } from "/skyport-core.js";

const $ = (q) => document.querySelector(q);
let host = null, VW = 1, VH = 1;
const D = () => host.deck;
const flying = () => D().missions;
const isHold = (m) => m.hold && !m.flight;
const holds = () => flying().filter(isHold);
const sectorOf = (id) => sectors.find((y) => y.list.some((s) => s.id === id));
const local = (x, y) => { const r = $("#skyport").getBoundingClientRect(); return { x: x - r.left, y: y - r.top }; };
export const setHover = (h) => { hover = h; };
const HUES = ["#f0502f", "#2f6bf0", "#efae12", "#8d4ff0", "#0fa877", "#ea5596"];
const EARTH_LOOK = ["#6fc46a", "#3f8ff0", "#4ea45c", "round", 1.7];
const v3 = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const UP = v3(0, 1, 0);
let rseed = 11;
const rnd = () => { rseed = (rseed * 16807) % 2147483647; return rseed / 2147483647; };
const hash3 = (x, y, z) => { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); };
const noise = (x, y, z) => { const a = Math.floor(x), b = Math.floor(y), c = Math.floor(z), f = (t) => t * t * (3 - 2 * t), u = f(x - a), v = f(y - b), w = f(z - c); return mix(mix(mix(hash3(a, b, c), hash3(a + 1, b, c), u), mix(hash3(a, b + 1, c), hash3(a + 1, b + 1, c), u), v), mix(mix(hash3(a, b, c + 1), hash3(a + 1, b, c + 1), u), mix(hash3(a, b + 1, c + 1), hash3(a + 1, b + 1, c + 1), u), v), w); };
const fbm = (d, f, o) => noise(d.x * f + o, d.y * f + o, d.z * f + o) * 0.65 + noise(d.x * f * 2.3 + o, d.y * f * 2.3 - o, d.z * f * 2.3) * 0.35;
const basis = (up, face = v3(0, 0, 1)) => { let x = v3().crossVectors(up, face); if (x.lengthSq() < 1e-4) x = v3().crossVectors(up, v3(1, 0.2, 0)); x.normalize(); return new T.Matrix4().makeBasis(x, up.clone().normalize(), v3().crossVectors(x, up).normalize()); };
const seat = (dir, r, spin = 0, s = 1, at = v3()) => basis(dir).multiply(new T.Matrix4().makeRotationY(spin)).scale(v3(s, s, s)).setPosition(dir.clone().multiplyScalar(r).add(at));
class Bag {
	constructor() { this.p = []; this.n = []; this.c = []; this.m = new T.Matrix4(); }
	add(geo, col, at = [0, 0, 0], rot = [0, 0, 0], sc = 1) {
		const g = geo.index ? geo.toNonIndexed() : geo.clone(), s = Array.isArray(sc) ? sc : [sc, sc, sc], k = new T.Color(col);
		g.applyMatrix4(new T.Matrix4().compose(v3(...at), new T.Quaternion().setFromEuler(new T.Euler(...rot)), v3(...s)).premultiply(this.m));
		const P = g.attributes.position.array, N = g.attributes.normal.array;
		for (let i = 0; i < P.length; i++) { this.p.push(P[i]); this.n.push(N[i]); }
		for (let i = 0; i < P.length / 3; i++) this.c.push(k.r, k.g, k.b);
		return this;
	}
	tri(a, b, c, col) { const n = v3().crossVectors(b.clone().sub(a), c.clone().sub(a)).normalize(); for (const q of [a, b, c]) { this.p.push(q.x, q.y, q.z); this.n.push(n.x, n.y, n.z); this.c.push(col.r, col.g, col.b); } }
	at(m, fn) { const o = this.m; this.m = o.clone().multiply(m); fn(this); this.m = o; return this; }
	geo() { const g = new T.BufferGeometry(); g.setAttribute("position", new T.Float32BufferAttribute(this.p, 3)); g.setAttribute("normal", new T.Float32BufferAttribute(this.n, 3)); g.setAttribute("color", new T.Float32BufferAttribute(this.c, 3)); return g; }
}
const gBox = (w, h, d) => new T.BoxGeometry(w, h, d).translate(0, h / 2, 0);
const gCyl = (a, b, h, n = 14) => new T.CylinderGeometry(a, b, h, n).translate(0, h / 2, 0);
const gCone = (r, h, n = 8) => new T.ConeGeometry(r, h, n).translate(0, h / 2, 0);
const gBall = (r, d = 1) => new T.IcosahedronGeometry(r, d);
const gTor = (R, r, a = 8, b = 28) => new T.TorusGeometry(R, r, a, b);
const gLathe = (pts, n = 24) => new T.LatheGeometry(pts.map(([x, y]) => new T.Vector2(x, y)), n);
const FLORA = {
	pine: (b, c) => { b.add(gCyl(0.03, 0.03, 0.1, 5), "#8a5a3c"); b.add(gCone(0.13, 0.24, 7), c, [0, 0.08, 0]); b.add(gCone(0.1, 0.2, 7), c, [0, 0.22, 0]); },
	round: (b, c) => { b.add(gCyl(0.025, 0.035, 0.16, 5), "#8a5a3c"); b.add(gBall(0.13, 1), c, [0, 0.24, 0]); },
	cactus: (b, c) => { b.add(new T.CapsuleGeometry(0.05, 0.2, 3, 7), "#4f9a5b", [0, 0.14, 0]); b.add(new T.CapsuleGeometry(0.03, 0.08, 3, 6), "#4f9a5b", [0.09, 0.17, 0]); },
	mushroom: (b, c) => { b.add(gCyl(0.035, 0.05, 0.14, 7), "#fff4e3"); b.add(new T.SphereGeometry(0.13, 10, 6, 0, 6.3, 0, 1.6), c, [0, 0.12, 0], [0, 0, 0], [1, 0.8, 1]); },
	crystal: (b, c) => { b.add(new T.OctahedronGeometry(0.09), c, [0, 0.12, 0], [0, 0, 0], [1, 2.2, 1]); b.add(new T.OctahedronGeometry(0.06), c, [0.1, 0.07, 0.03], [0, 0, -0.4], [1, 2, 1]); },
	none: () => {},
};
const shade = (c, k) => new T.Color(c).lerp(new T.Color(k < 0 ? "#1a1a40" : "#ffffff"), Math.abs(k));
const LANDMARK = {
	"sim-station": (b) => { b.add(gBox(0.06, 0.5, 0.06), "#fff"); b.add(gTor(0.3, 0.07), "#f0502f", [0, 0.75, 0]); b.add(gTor(0.13, 0.06), "#fff", [0, 0.75, 0]); },
	"sim-checkout": (b) => [[0, 0], [0.34, 0.1], [-0.26, 0.2]].forEach(([x, z]) => { b.add(gBox(0.3, 0.05, 0.3), "#33334a", [x, 0, z]); b.add(gCone(0.13, 0.46, 14), "#f0502f", [x, 0.05, z]); b.add(gCyl(0.066, 0.085, 0.09), "#fff", [x, 0.2, z]); }),
	"caleb-mills-dev": (b) => { b.add(gBox(0.6, 0.36, 0.46), "#fff6ee"); b.add(gCone(0.5, 0.36, 4), "#4b2fb0", [0, 0.36, 0], [0, 0.785, 0]); b.add(gBox(0.14, 0.24, 0.04), "#f0502f", [0, 0, 0.225]); b.add(gBox(0.09, 0.28, 0.09), "#fff6ee", [0.18, 0.42, 0]); },
	"docs-hub": (b) => ["#fff4d6", "#f0502f", "#ffb62e", "#ffffff", "#8d4ff0"].forEach((c, i) => b.add(gBox(0.6 - (i % 2) * 0.07, 0.13, 0.42), c, [0, i * 0.135, 0], [0, (i % 3) * 0.25 - 0.2, 0])),
	"photo-wall": (b) => { b.add(gBox(0.04, 0.7, 0.04), "#6b4a35", [-0.2, 0, -0.06], [0, 0, 0.12]); b.add(gBox(0.04, 0.7, 0.04), "#6b4a35", [0.2, 0, -0.06], [0, 0, -0.12]); b.add(gBox(0.72, 0.54, 0.06), "#fff", [0, 0.3, 0]); b.add(gBox(0.58, 0.4, 0.02), "#6cc5ea", [0, 0.37, 0.035]); b.add(gCone(0.2, 0.22, 4), "#3b8d61", [-0.08, 0.37, 0.03], [0, 0, 0], [1, 1, 0.12]); },
	"recipe-box": (b) => { b.add(gCyl(0.34, 0.3, 0.34, 20), "#e8e3f0"); b.add(gCyl(0.36, 0.36, 0.05, 20), "#d94f3c", [0, 0.34, 0]); b.add(gBall(0.06), "#33334a", [0, 0.44, 0]); b.add(gTor(0.08, 0.03), "#33334a", [0.37, 0.22, 0], [0, 1.57, 0]); b.add(gTor(0.08, 0.03), "#33334a", [-0.37, 0.22, 0], [0, 1.57, 0]); },
	mailroom: (b) => { b.add(gBox(0.08, 0.42, 0.08), "#6b4a35"); b.add(new T.CapsuleGeometry(0.17, 0.34, 4, 14), "#e0524a", [0, 0.55, 0], [0, 0, 1.57]); b.add(gBox(0.04, 0.26, 0.04), "#ffd166", [0.14, 0.6, 0.18]); b.add(gBox(0.13, 0.09, 0.03), "#ffd166", [0.17, 0.78, 0.18]); },
	"invoice-bot": (b) => { b.add(gBox(0.4, 0.34, 0.3), "#f4f2fa", [0, 0.1, 0]); b.add(gBox(0.32, 0.24, 0.26), "#cfd6ea", [0, 0.48, 0]); b.add(gBall(0.045), "#1f2333", [-0.07, 0.61, 0.13]); b.add(gBall(0.045), "#1f2333", [0.07, 0.61, 0.13]); b.add(gCyl(0.012, 0.012, 0.16, 5), "#33334a", [0, 0.72, 0]); b.add(gBall(0.05), "#f0502f", [0, 0.9, 0]); b.add(gBox(0.1, 0.12, 0.14), "#33334a", [-0.11, 0, 0]); b.add(gBox(0.1, 0.12, 0.14), "#33334a", [0.11, 0, 0]); },
	"uptime-lamp": (b) => { ["#fff", "#e0524a", "#fff", "#e0524a"].forEach((c, i) => b.add(gCyl(0.2 - i * 0.025, 0.225 - i * 0.025, 0.21, 16), c, [0, i * 0.21, 0])); b.add(gCyl(0.1, 0.1, 0.14, 12), "#fff3a6", [0, 0.84, 0]); b.add(gCone(0.16, 0.14, 16), "#33334a", [0, 0.98, 0]); },
	"backup-tender": (b) => [[-0.2, 0, 0], [0.2, 0, 0], [0, 0.36, 0]].forEach(([x, y, z], i) => { b.add(gCyl(0.18, 0.18, 0.34, 16), ["#54697f", "#7b93ab", "#f0a13c"][i], [x, y, z]); b.add(gTor(0.18, 0.02, 6, 20), "#fff", [x, y + 0.12, z], [1.57, 0, 0]); b.add(gTor(0.18, 0.02, 6, 20), "#fff", [x, y + 0.24, z], [1.57, 0, 0]); }),
	shortlink: (b) => { b.add(gTor(0.24, 0.08), "#7d4fd0", [-0.13, 0.34, 0], [0, 0.5, 0]); b.add(gTor(0.24, 0.08), "#ffd166", [0.15, 0.34, 0], [0, -0.9, 0]); },
	"pixel-press": (b) => [".##.##.", "#######", "#######", ".#####.", "..###..", "...#..."].forEach((r, y) => [...r].forEach((c, x) => c === "#" && b.add(gBox(0.11, 0.11, 0.16), (x + y) % 2 ? "#ff4f6a" : "#e8365a", [(x - 3) * 0.115, (5 - y) * 0.115 + 0.08, 0]))),
	"tiny-queue": (b) => [0, 1, 2, 3].forEach((i) => { b.add(gCyl(0.07, 0.1, 0.16 + i * 0.07, 12), HUES[i], [(i - 1.5) * 0.25, 0, 0]); b.add(gBall(0.09, 2), HUES[i], [(i - 1.5) * 0.25, 0.23 + i * 0.07, 0]); }),
	"env-doctor": (b) => { b.add(gBox(0.56, 0.5, 0.4), "#fff"); b.add(gBox(0.12, 0.34, 0.03), "#e03d52", [0, 0.08, 0.2]); b.add(gBox(0.34, 0.12, 0.03), "#e03d52", [0, 0.19, 0.2]); b.add(gBox(0.62, 0.06, 0.46), "#e03d52", [0, 0.5, 0]); },
	"changelog-gen": (b) => ["#e8dcc0", "#9fc45f", "#e8dcc0", "#d9703f"].forEach((c, i) => b.add(gBox(0.5 - i * 0.07, 0.19, 0.34 - i * 0.04), c, [0, i * 0.2, 0], [0, i * 0.3, 0])),
	"type-foundry": (b) => { b.add(gBox(0.14, 0.84, 0.16), "#f2ead8", [-0.17, 0, 0], [0, 0, -0.36]); b.add(gBox(0.14, 0.84, 0.16), "#f2ead8", [0.17, 0, 0], [0, 0, 0.36]); b.add(gBox(0.34, 0.11, 0.14), "#f0502f", [0, 0.24, 0]); },
	"lone-exo": (b) => { b.add(gCyl(0.26, 0.3, 0.16, 8), "#dfe6ff"); b.add(new T.SphereGeometry(0.25, 14, 8, 0, 6.3, 0, 1.6), "#7aa2ff", [0, 0.15, 0]); b.add(gCyl(0.02, 0.02, 0.36, 6), "#fff", [0, 0.36, 0]); b.add(gBall(0.05), "#f0502f", [0, 0.74, 0]); },
	crane: (b) => { for (let i = 0; i < 6; i++) b.add(gBox(0.09, 0.16, 0.09), i % 2 ? "#ffcf3d" : "#2a2a3e", [-0.2, i * 0.16, 0]); b.add(gBox(0.9, 0.07, 0.07), "#ffcf3d", [0.08, 0.96, 0]); b.add(gBox(0.015, 0.34, 0.015), "#2a2a3e", [0.42, 0.62, 0]); b.add(gBox(0.18, 0.15, 0.18), "#f0502f", [0.42, 0.48, 0]); b.add(gBox(0.16, 0.14, 0.14), "#2a2a3e", [-0.3, 0.9, 0]); },
	"moon-golf": (b) => { b.add(gCyl(0.46, 0.5, 0.06, 24), "#b9e58c"); b.add(gCyl(0.016, 0.016, 0.8, 6), "#fff", [0.1, 0, 0]); b.add(gBox(0.28, 0.18, 0.02), "#f0502f", [0.25, 0.6, 0]); b.add(gBall(0.07, 2), "#fff", [-0.22, 0.12, 0.16]); },
	"word-ladder": (b) => { b.add(gBox(0.06, 0.95, 0.06), "#b2513f", [-0.18, 0, 0]); b.add(gBox(0.06, 0.95, 0.06), "#b2513f", [0.18, 0, 0]); for (let i = 0; i < 5; i++) b.add(gBox(0.34, 0.05, 0.05), "#fff1d0", [0, 0.1 + i * 0.18, 0]); },
	"tile-smith": (b) => { for (let x = 0; x < 3; x++) for (let z = 0; z < 3; z++) b.add(gBox(0.2, 0.08 + ((x * 5 + z * 7) % 4) * 0.13, 0.2), ["#25507a", "#f6d266", "#49c5c0", "#f0776a"][(x + z * 2) % 4], [(x - 1) * 0.21, 0, (z - 1) * 0.21]); },
	earth: (b) => { b.add(gCyl(0.36, 0.4, 0.26, 20), "#fff"); b.add(gCyl(0.3, 0.37, 0.07, 20), "#f0502f", [0, 0.26, 0]); b.add(gCyl(0.04, 0.05, 0.5, 8), "#fff", [0, 0.33, 0]); b.add(new T.SphereGeometry(0.27, 18, 8, 0, 6.3, 0, 1), "#dcd6ef", [0, 1.1, 0.12], [Math.PI + 0.5, 0, 0]); b.add(gBall(0.05), "#f0502f", [0, 1.02, 0.2]); },
};
const SPARE_LANDMARKS = Object.keys(LANDMARK).filter((k) => !["crane", "earth", "sim-station", "sim-checkout"].includes(k));
const landmark = (b, id, w) => LANDMARK[w.site ? "crane" : Object.hasOwn(LANDMARK, id) ? id : w.sim ? "sim-station" : SPARE_LANDMARKS[hash(id) % SPARE_LANDMARKS.length]](b);
function planetBag(look, r, { flats = [], ts = 1, detail = 18, off = 0, trees = 30, avoid = [], hole = null, th = 0.5, band = null, caps = false } = {}) {
	const b = new Bag(), [land, water, high, flora, freq] = look;
	const hgt = (d) => { let h = fbm(d, freq, off + 5); for (const f of flats) h += (th + 0.06 - h) * smooth(0.91, 0.975, d.dot(f)); return h; };
	b.rad = (d) => { const h = hgt(d); return r * (1 + (h > th ? Math.floor((h - th) * 14) * (band ? 0.008 : 0.026) + (band ? 0.008 : 0.035) : 0)); };
	const P = new T.IcosahedronGeometry(1, detail).attributes.position, cols = [land, water, high].map((c) => new T.Color(c)), stripes = band?.map((c) => new T.Color(c)), snow = new T.Color("#fbf8ff");
	for (let i = 0; i < P.count; i += 3) {
		const q = [0, 1, 2].map((k) => v3().fromBufferAttribute(P, i + k).normalize()), mid = v3().add(q[0]).add(q[1]).add(q[2]).normalize();
		if (hole?.(mid)) continue;
		const h = hgt(mid), polar = caps && Math.abs(mid.y) > 0.82 - h * 0.12, c = (polar ? snow : stripes ? stripes[((Math.floor((mid.y + mid.x * 0.18 + noise(mid.x * 2.4 + off, mid.y * 2.4, mid.z * 2.4) * 0.28) * 5.5) % 3) + 3) % 3] : cols[h > th + 0.14 ? 2 : h > th ? 0 : 1]).clone().multiplyScalar(0.94 + hash3(mid.x * 9, mid.y * 9, mid.z * 9) * 0.12);
		b.tri(...q.map((x) => x.multiplyScalar(b.rad(x.clone()))), c);
	}
	for (let i = 0, n = 0; n < trees && i < 700; i++) {
		const d = v3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1).normalize();
		if ((!band && hgt(d) < th + 0.015) || [...flats, ...avoid].some((a) => a.dot(d) > 0.94)) continue;
		n++;
		b.at(seat(d, b.rad(d) - 0.02, rnd() * 6, (0.7 + rnd() * 0.6) * ts), () => FLORA[flora](b, shade(land, n % 3 === 0 ? 0.25 : n % 3 === 1 ? -0.22 : -0.38)));
	}
	return b;
}
function tone(m, { rim = 0.5, rimColor = "#cfc4ff", sat } = {}) {
	m.onBeforeCompile = (s) => {
		s.uniforms.uRim = { value: new T.Color(rimColor).multiplyScalar(rim) };
		s.uniforms.uSat = sat ?? { value: 1 };
		s.fragmentShader = "uniform vec3 uRim; uniform float uSat;\n" + s.fragmentShader.replace("#include <opaque_fragment>", "outgoingLight += pow(1. - max(dot(normal, normalize(vViewPosition)), 0.), 3.) * uRim; outgoingLight = mix(vec3(dot(outgoingLight, vec3(.3, .55, .15))), outgoingLight, uSat) * mix(.5, 1., uSat);\n#include <opaque_fragment>");
	};
	return m;
}
const paint = (o = {}) => tone(new T.MeshLambertMaterial({ vertexColors: true }), o);
const renderer = new T.WebGLRenderer({ canvas: $("#sky-gl"), antialias: true, alpha: true });
const scene = new T.Scene();
const ray = new T.Raycaster(), pointer = new T.Vector2();
const hits = [];
const hit = (mesh, type, id) => { mesh.userData.hit = { type, id }; hits.push(mesh); return mesh; };
const unhit = (mesh) => { const i = hits.indexOf(mesh); if (i >= 0) hits.splice(i, 1); };
let hover = null;
function pickAt(x, y, cam) {
	const at = local(x, y);
	ray.setFromCamera(new T.Vector2((at.x / VW) * 2 - 1, 1 - (at.y / VH) * 2), cam);
	const h = ray.intersectObjects(hits, false)[0];
	return h ? h.object.userData.hit : null;
}
const openHit = (h) => host.act(h.type, h.id);
function bindCanvas(cam, { drag, wheel, tap, up } = {}) {
	const cv = $("#sky-gl");
	let d = null;
	cv.addEventListener("pointerdown", (e) => { d = { x: e.clientX, y: e.clientY, n: 0 }; cv.setPointerCapture(e.pointerId); });
	cv.addEventListener("pointermove", (e) => {
		const at = local(e.clientX, e.clientY);
		pointer.set((at.x / VW) * 2 - 1, 1 - (at.y / VH) * 2);
		if (d) { const dx = e.clientX - d.x, dy = e.clientY - d.y; d.x = e.clientX; d.y = e.clientY; d.n += Math.abs(dx) + Math.abs(dy); if (d.n > 5) { cv.style.cursor = "grabbing"; drag?.(dx, dy, e); } }
		else { hover = pickAt(e.clientX, e.clientY, cam); cv.style.cursor = hover ? "pointer" : "grab"; }
	});
	cv.addEventListener("pointerup", (e) => { const o = d; d = null; cv.style.cursor = "grab"; up?.(e); if (!o || o.n > 5) return; const h = pickAt(e.clientX, e.clientY, cam); if (tap && tap(h, e)) return; if (h) openHit(h); else host.close(); });
	cv.addEventListener("wheel", (e) => { e.preventDefault(); wheel?.(e); }, { passive: false });
}
const ROAM = [-9, -8, -7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5].flatMap((y) => [-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6].map((x) => [x * 22, y * 18])).sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
const Tags = {
	map: new Map(), pad: { l: 20, r: 20, t: 70, b: 120 }, q: [],
	put(id, cls, html, act, key, p, o = {}) {
		let t = this.map.get(id);
		if (!t) { t = { el: document.createElement("button") }; t.el.dataset.act = act; t.el.dataset.id = key; $("#sky-tags").append(t.el); this.map.set(id, t); }
		const sig = cls + html;
		if (t.sig !== sig) { t.sig = sig; t.cls = cls; t.el.className = "tag " + cls; t.el.innerHTML = `<span>${html}</span>`; t.w = 0; }
		t.hot = hover && hover.id === key && act === hover.type;
		t.p = p.clone(); t.o = o; t.live = true;
		this.q.push(t);
	},
	flush(cam) {
		const placed = [...(this.block ?? [])], W = VW, HH = VH, pd = this.pad;
		this.q.sort((a, b) => (b.o.prio ?? 0) + (b.hot ? 50 : 0) - (a.o.prio ?? 0) - (a.hot ? 50 : 0));
		for (const t of this.q) {
			if (!t.w) { t.w = t.el.firstChild.offsetWidth; t.h = t.el.firstChild.offsetHeight; }
			const c = t.p.clone().applyMatrix4(cam.matrixWorldInverse), behind = cam.isPerspectiveCamera && c.z > -0.1;
			const s = t.p.project(cam);
			let x = (s.x * 0.5 + 0.5) * W, y = (0.5 - s.y * 0.5) * HH, off = behind;
			if (t.o.stick) {
				if (behind) { x = c.x < 0 ? 0 : W; y = HH * 0.4; off = false; }
				x = clamp(x, pd.l + t.w / 2, W - pd.r - t.w / 2);
				y = clamp(y, pd.t + (t.o.below ? 0 : t.h), HH - pd.b - (t.o.below ? t.h : 0));
			}
			const l0 = x - t.w / 2, t0 = t.o.below ? y : y - t.h, hits = (list, l, top) => list.some((r) => l < r.l + r.w + 6 && l + t.w + 6 > r.l && top < r.t + r.h + 4 && top + t.h + 4 > r.t);
			const inside = (l, top) => top >= pd.t - 24 && top + t.h <= HH - 8 && l >= 8 && l + t.w <= W - 8;
			const free = ([dx, dy]) => (!t.o.roam || inside(l0 + dx, t0 + dy)) && !hits(placed, l0 + dx, t0 + dy) && !(t.o.roam && hits(this.bodies, l0 + dx, t0 + dy));
			const spots = t.o.roam ? ROAM : ROAM.slice(0, 1);
			const best = spots.find(free), keep = t.spot && best && free(t.spot) && Math.hypot(...t.spot) < Math.hypot(...best) + 40;
			const spot = (keep ? t.spot : best) || (t.o.stick && spots.find(([dx, dy]) => inside(l0 + dx, t0 + dy) && !hits(placed, l0 + dx, t0 + dy)));
			t.spot = spot || null;
			const [dx, dy] = spot || ROAM[0], l = l0 + dx, top = t0 + dy;
			if (!spot && !t.hot) off = true;
			if (top < pd.t - 24) off = true;
			if (!off) placed.push({ l, t: top, w: t.w, h: t.h });
			t.el.classList.toggle("off", !!off);
			t.el.classList.toggle("hot", !!t.hot);
			t.el.style.transform = `translate(${l.toFixed(1)}px,${top.toFixed(1)}px)`;
		}
		this.map.forEach((t, k) => { if (!t.live) { t.el.remove(); this.map.delete(k); } t.live = false; });
		this.q = [];
	},
};
class Cloud {
	constructor(n, geo = new T.IcosahedronGeometry(1, 1), mat = new T.MeshLambertMaterial({ color: "#fff", emissive: "#ffffff", emissiveIntensity: 0.18 })) {
		this.mesh = new T.InstancedMesh(geo, mat, n);
		this.mesh.frustumCulled = false;
		this.mesh.setColorAt(0, new T.Color("#fff"));
		this.n = n; this.list = []; this.g = 0.9; this.o = new T.Object3D();
		scene.add(this.mesh);
	}
	add(at, vel, size, life, col = "#fff", grow = 2, fall = 0) { if (this.list.length < this.n) this.list.push({ at: at.clone(), vel: vel.clone(), size, life, max: life, col: new T.Color(col), grow, fall }); }
	update(dt) {
		let i = 0;
		this.list = this.list.filter((p) => (p.life -= dt) > 0);
		for (const p of this.list) {
			p.at.addScaledVector(p.vel, dt); p.vel.multiplyScalar(Math.pow(0.3, dt)); p.vel.y -= p.fall * dt;
			const a = p.life / p.max;
			this.o.position.copy(p.at); this.o.scale.setScalar(p.size * (1 + (1 - a) * p.grow) * Math.min(1, a * 2.4)); this.o.rotation.set(p.max * 9, p.size * 99, 0); this.o.updateMatrix();
			this.mesh.setMatrixAt(i, this.o.matrix); this.mesh.setColorAt(i, p.col); i++;
		}
		this.mesh.count = i; this.mesh.instanceMatrix.needsUpdate = true; if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
	}
}
const rocketCache = {};
function rocketGeo(col) {
	if (rocketCache[col]) return rocketCache[col];
	const b = new Bag();
	b.add(gLathe([[0, 0.14], [0.15, 0.14], [0.2, 0.24], [0.235, 0.42], [0.247, 0.58], [0.235, 0.74], [0.2, 0.9]], 28), "#fff");
	b.add(gLathe([[0.203, 0.89], [0.16, 1.02], [0.105, 1.13], [0.045, 1.22], [0, 1.25]], 28), col);
	b.add(gTor(0.222, 0.016, 8, 28), col, [0, 0.36, 0], [1.57, 0, 0]);
	b.add(gLathe([[0.16, 0.03], [0.125, 0.15]], 20), "#4d4a66"); b.add(gLathe([[0.125, 0.15], [0.15, 0.03]], 20), "#2d2b40");
	for (let i = 0; i < 3; i++) b.at(new T.Matrix4().makeRotationY((i / 3) * 6.2832 + Math.PI), () => {
		const s = new T.Shape(); s.moveTo(0.17, 0.48); s.quadraticCurveTo(0.42, 0.36, 0.43, 0.0); s.quadraticCurveTo(0.34, 0.16, 0.19, 0.2);
		b.add(new T.ExtrudeGeometry(s, { depth: 0.05, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 2 }).translate(0, 0, -0.025), col, [0, 0, 0], [0, -1.5708, 0]);
	});
	for (const x of [-1, 1]) b.add(new T.SphereGeometry(0.083, 16, 12), "#fff", [x * 0.082, 0.7, 0.2], [0, 0, 0], [1, 1.12, 0.6]);
	return (rocketCache[col] = b.geo());
}
const flagGeo = (col) => { const b = new Bag(); b.add(gCyl(0.02, 0.02, 0.85, 6), "#fff"); b.add(gBall(0.035), "#ffd166", [0, 0.87, 0]); const f = new T.PlaneGeometry(0.46, 0.28, 8, 1).translate(0.24, 0.68, 0), p = f.attributes.position; for (let i = 0; i < p.count; i++) p.setZ(i, Math.sin(p.getX(i) * 12) * 0.03); f.computeVertexNormals(); b.add(f, col); return b.geo(); };
const flagCache = {};
const flagMesh = (col, mat) => new T.Mesh((flagCache[col] ??= flagGeo(col)), mat);
const DOTC = new T.Color("#dfe3ff"), HOLDC = new T.Color("#ffb52e");
class Fleet {
	constructor({ ends, mat, dots = "#ffffff", dotSize = 0.035, dotAlpha = 0.85, puff = "#ffffff", faces = true, trail = 26 }) {
		this.ends = ends; this.mat = mat; this.ships = new Map(); this.puff = puff; this.faces = faces; this.trail = trail; this.dotSize = dotSize; this.slow = 0;
		this.cloud = new Cloud(420);
		this.dots = new T.InstancedMesh(new T.SphereGeometry(1, 8, 6), new T.MeshBasicMaterial({ color: dots, transparent: true, opacity: dotAlpha }), 500);
		this.dots.frustumCulled = false; this.dots.setColorAt(0, DOTC);
		scene.add(this.dots);
		this.slots = new Map();
	}
	slot(m, pool) {
		const k = pool + ":" + m.id;
		if (!this.slots.has(k)) { const used = new Set(flying().filter((x) => x !== m && (pool === "pad" ? !x.p : x.station === m.station)).map((x) => this.slots.get(pool + ":" + x.id))); let n = 0; while (used.has(n)) n++; this.slots.set(k, n); }
		return this.slots.get(k);
	}
	ship(m) {
		let s = this.ships.get(m.id);
		if (s && s.col === m.color) return s;
		if (s) this.drop(m.id);
		const g = new T.Group(), col = m.color, body = new T.Mesh(rocketGeo(col), this.mat);
		g.add(body); inked(g, body.geometry, 1);
		const beacon = new T.Group(), loop = new T.Mesh(new T.TorusGeometry(0.62, 0.07, 10, 56), new T.MeshBasicMaterial({ color: LOOK.hold }));
		loop.rotation.x = Math.PI / 2; beacon.add(loop, glow(2.6, LOOK.hold, LOOK.glow + 0.1)); beacon.position.y = 0.06; g.add(beacon);
		const eyes = [-1, 1].map((x) => { const e = new T.Mesh(new T.SphereGeometry(0.042, 12, 10), new T.MeshBasicMaterial({ color: "#1b1830" })); e.position.set(x * 0.082, 0.7, 0.235); g.add(e); return e; });
		const flame = new T.Mesh(gLathe([[0, -1], [0.06, -0.75], [0.13, -0.3], [0.1, 0.05], [0, 0.1]], 12), new T.MeshBasicMaterial({ color: "#ff9a1f" })), core = new T.Mesh(gLathe([[0, -0.6], [0.04, -0.42], [0.08, -0.18], [0.05, 0.06], [0, 0.1]], 12), new T.MeshBasicMaterial({ color: "#fff3b8" }));
		g.add(flame, core);
		const h = hit(new T.Mesh(new T.SphereGeometry(0.75, 8, 6), new T.MeshBasicMaterial({ visible: false })), "mission", m.id);
		h.position.y = 0.6; g.add(h);
		const flag = flagMesh(col, this.mat);
		flag.visible = false;
		scene.add(g, flag);
		s = { col, g, beacon, body, eyes, flame, core, hit: h, flag };
		this.ships.set(m.id, s);
		return s;
	}
	drop(id) { const s = this.ships.get(id); scene.remove(s.g, s.flag); unhit(s.hit); this.ships.delete(id); }
	curve(e) { return new T.CubicBezierCurve3(e.a, e.a.clone().addScaledVector(e.ua, e.lift ?? 3), e.b.clone().addScaledVector(e.ub, e.drop ?? 3), e.b); }
	pose(m, now) {
		const q = flightPose(m, now), e = this.ends(m), c = this.curve(e), t = q.p, at = c.getPoint(t);
		let up = t < 0.004 ? e.ua.clone() : c.getTangent(Math.min(t, 0.999)).normalize();
		const s = smooth(0.58, 0.77, t);
		if (s > 0) { const side = v3().crossVectors(up, e.ub).normalize(); if (side.lengthSq() < 0.1) side.set(1, 0, 0); up.lerp(e.ub, s).addScaledVector(side, Math.sin(s * Math.PI) * 0.7).normalize(); }
		const k = e.s ?? 1;
		if (t > 0.2 && t < 0.97) at.addScaledVector(e.ub, Math.sin(now / 700 + m.hue) * 0.07 * k);
		if (q.kind === "launch" && q.k < 0.2) at.add(v3((Math.random() - 0.5) * 0.03 * k, 0, (Math.random() - 0.5) * 0.03 * k));
		const hop = isHold(m) && !m.p ? Math.max(0, Math.sin(now / 260 + m.hue * 2)) * smooth(0.55, 0.9, Math.sin(now / 1900 + m.hue)) * 0.16 : 0;
		at.addScaledVector(up, hop * k);
		return { at, up, q, e, c, s: k * (m.born ? smooth(0, 700, now - m.born - 500) + Math.sin(clamp((now - m.born - 500) / 700) * Math.PI) * 0.25 : 1), hop };
	}
	update(now, dt, cam) {
		const o = new T.Object3D(), eye = cam.getWorldPosition(v3());
		let n = 0;
		for (const id of [...this.ships.keys()]) if (!flying().some((m) => m.id === id)) this.drop(id);
		for (const m of flying()) {
			const s = this.ship(m), P = this.pose(m, now), { at, up, q, e } = P, k = P.s;
			s.P = P;
			const face = cam.isOrthographicCamera ? cam.getWorldDirection(v3()).negate() : eye.clone().sub(at);
			face.addScaledVector(up, -face.dot(up)).normalize();
			const squash = m.flight?.kind === "land" && q.k > 0.58 ? 1 - 0.26 * Math.exp(-(q.k - 0.58) * 24) * Math.cos((q.k - 0.58) * 55) : 1 + P.hop * 0.4;
			s.g.position.copy(at); s.g.quaternion.setFromRotationMatrix(basis(up, face)); s.g.scale.set(k * (2 - squash), k * squash, k * (2 - squash));
			s.g.visible = k > 0.01;
			s.beacon.visible = isHold(m);
			if (s.beacon.visible) s.beacon.scale.setScalar(REDUCED ? 1 : 1.05 + Math.sin(now / 260) * 0.1);
			const blink = (now / 1000 + m.hue * 0.7) % 3.4 < 0.12 ? 0.1 : 1;
			s.eyes.forEach((x, i) => { x.position.set((i ? 1 : -1) * 0.082 + pointer.x * 0.02, 0.7 + pointer.y * 0.02, 0.232); x.scale.set(1, blink * 1.1, 0.5); });
			const th = q.thrust * (q.kind === "launch" ? 1.5 : 0.75) * (0.8 + Math.random() * 0.35);
			s.flame.visible = s.core.visible = q.thrust > 0;
			s.flame.scale.set(1, th, 1); s.core.scale.set(1, th, 1); s.flame.position.y = s.core.position.y = 0.1;
			if (q.thrust > 0 && q.kind) {
				const ring = (c, u, sp, rise, size, life) => { const a = Math.random() * 6.28, x = v3().crossVectors(u, v3(0.1, 0.05, 1)).normalize(), z = v3().crossVectors(x, u), out = x.multiplyScalar(Math.cos(a)).addScaledVector(z, Math.sin(a)); this.cloud.add(c.clone().addScaledVector(out, 0.2 * k), out.clone().multiplyScalar(sp * k).addScaledVector(u, rise * k), size * k, life, this.puff, 2.2); };
				if (q.kind === "launch" && q.k < 0.3) { for (let i = 0; i < 3; i++) ring(e.a, e.ua, 1.6 + Math.random() * 1.6, 0.15 + Math.random() * 0.3, 0.13, 1.1); }
				if (!(q.kind === "launch" && q.k < 0.16) && Math.random() < (q.kind === "launch" ? 0.9 : 0.4)) this.cloud.add(at.clone().addScaledVector(up, -0.6 * k), up.clone().multiplyScalar(-0.6 * k), 0.11 * k, 0.9, this.puff, 2);
				if (q.kind === "land" && q.k > 0.36 && q.k < 0.6) ring(e.b, e.ub, 1.7, 0.1, 0.11, 0.8);
			}
			s.flag.visible = q.flag > 0;
			if (q.flag > 0) {
				const f = q.flag, pop = f >= 1 ? 1 : 1 + 2.7 * Math.pow(f - 1, 3) + 1.7 * Math.pow(f - 1, 2), fp = e.flag ?? { at: e.b.clone().add(v3(0.5 * k, 0, 0.12 * k)), up: e.ub };
				s.flag.position.copy(fp.at); s.flag.quaternion.setFromRotationMatrix(basis(fp.up, face)); s.flag.rotateY(Math.sin(now / 700) * 0.25); s.flag.scale.setScalar(Math.max(0.01, pop) * k * 1.15);
				if (m.flight && q.k > 0.68 && q.k < 0.86) for (let i = 0; i < 3; i++) this.cloud.add(fp.at.clone().addScaledVector(fp.up, k * 0.9), v3((Math.random() - 0.5) * 4 * k, (1 + Math.random() * 2.4) * k, (Math.random() - 0.5) * 4 * k).applyMatrix4(basis(fp.up)), 0.05 * k, 2.2, HUES[(Math.random() * 6) | 0], 0, 2.4 * k);
			}
			if (!m.landed || m.flight) for (let i = 1; i < this.trail; i++) { const t = (i + (REDUCED ? 0 : (now / 900) % 1)) / this.trail; if (t < q.p + 0.02 || t > 0.985 || n >= 500) continue; const hot = isHold(m); o.position.copy(P.c.getPoint(t)); o.scale.setScalar(this.dotSize * k * (hot ? 1.3 : 1)); o.updateMatrix(); this.dots.setMatrixAt(n, o.matrix); this.dots.setColorAt(n++, hot ? HOLDC : DOTC); }
		}
		this.dots.count = n; this.dots.instanceMatrix.needsUpdate = this.dots.instanceColor.needsUpdate = true;
		this.cloud.update(dt);
	}
	tags(now, o = {}) {
		for (const m of flying()) {
			const s = this.ships.get(m.id); if (!s) continue;
			const h = isHold(m);
			if (m.landed && !m.flight) continue;
			Tags.put("m:" + m.id, "shiptag" + (h ? " hold" : ""), `<i style="background:${m.color}"></i><b>${esc(m.id)} <em>${esc(h ? m.ask : m.label)}</em></b>`, "mission", m.id, (h && o.where?.(m)) || s.P.at.clone().addScaledVector(s.P.up, 1.45 * s.P.s).add(v3(0, (o.lift ?? 0) * s.P.s, 0)), { prio: h ? 68 : 20, stick: h, roam: true });
		}
	}
	reset() { this.slots.clear(); for (const id of [...this.ships.keys()]) this.drop(id); this.cloud.list = []; }
}
function run(cam, step) {
	let last = performance.now(), w = 0, h = 0;
	const stage = $("#skyport");
	renderer.setAnimationLoop(() => {
		const now = performance.now(), dt = Math.min(0.05, (now - last) / 1000);
		last = now;
		VW = stage.clientWidth; VH = stage.clientHeight;
		if (!VW || !VH) return;
		if (VW !== w || VH !== h) { w = VW; h = VH; renderer.setPixelRatio(Math.min(1.75, devicePixelRatio || 1)); renderer.setSize(w, h, false); fitHome(); }
		step(now, dt, w, h);
		renderer.render(scene, cam);
		Tags.flush(cam);
	});
}
const ease = (dt, k) => (REDUCED ? 1 : 1 - Math.exp(-dt * k));
const LOOK = {"hold":"#ffa800","rim":0.2,"rimColor":"#c9d0ff","glow":0.42,"sunAt":[-26,40,24],"ink":"#0e0b2e","keyLit":"#f3f1ff","keyShade":"#8d98ee","inkPx":1.5,"keyPx":1.1,"ramp":[138,210,255],"hemi":["#f6f5ff","#a78bd6",2],"sun":["#fff2dc",1.8],"dots":"#dfe3ff","puff":"#d5d8ff"};
let L = { spots: new Map(), labels: new Map(), reach: 12 }, sectors = [];
const HUD = () => ({ l: 26, r: 26, t: 84, b: 104 });
function freeRect() {
	const e = $(host.reading ? "#sky-reader" : "#sky-sheet");
	return { l: 0, t: 84, b: 100, r: VW - e.offsetLeft };
}

const cam = new T.OrthographicCamera(-1, 1, 1, -1, 1, 400);
const COSP = Math.cos(PITCH), DIR = v3(0, SINP, COSP), UPV = v3(0, COSP, -SINP);
const TOP = v3(-0.1, 1, 0.1).normalize(), SITES = [v3(0.72, 0.72, 0.42), v3(-0.78, 0.66, 0.42), v3(0.1, 0.5, 1)].map((d) => d.normalize());
const PADS = [58, 122, 32, 148, 8, 172, 90].map((d) => { const a = (d * Math.PI) / 180; return UPV.clone().multiplyScalar(0.93).addScaledVector(DIR, 0.36).multiplyScalar(Math.sin(a)).add(v3(Math.cos(a), 0, 0)).normalize(); });
const HQ = UPV.clone().multiplyScalar(0.78).addScaledVector(DIR, 0.66).normalize();
const ER = LOOK.earth ?? 4.2;
const worlds = {};
let glowTex;
const SUN = v3(...LOOK.sunAt).normalize();
const HULL = { res: { value: new T.Vector2(1, 1) }, ink: { value: 2 }, key: { value: 3.2 } };
const sunView = new T.Vector2(SUN.x, SUN.dot(UPV)).normalize();
function hullMat(px, a, b, back) {
	return new T.ShaderMaterial({ side: T.BackSide, uniforms: { uRes: HULL.res, uPx: px, uA: { value: new T.Color(a) }, uB: { value: new T.Color(b) }, uSun: { value: sunView }, uBack: { value: back * 0.005 } },
		vertexShader: "attribute vec3 sn;uniform vec2 uRes,uSun;uniform float uPx,uBack;varying float vK;void main(){vec4 c=projectionMatrix*modelViewMatrix*vec4(position,1.);vec2 d=normalize((normalMatrix*sn).xy+1e-5);vK=dot(d,uSun);c.xy+=d*uPx*2./uRes*c.w;c.z+=uBack;gl_Position=c;}",
		fragmentShader: "uniform vec3 uA,uB;varying float vK;void main(){gl_FragColor=vec4(mix(uB,uA,smoothstep(-.35,.35,vK)),1.);\n#include <colorspace_fragment>\n}" });
}
const hulls = new WeakMap(), hullMats = {};
function hullGeo(geo) {
	if (hulls.has(geo)) return hulls.get(geo);
	const P = geo.attributes.position, N = geo.attributes.normal, sum = new Map(), key = [], out = new Float32Array(P.count * 3);
	for (let i = 0; i < P.count; i++) { const k = `${Math.round(P.getX(i) * 400)},${Math.round(P.getY(i) * 400)},${Math.round(P.getZ(i) * 400)}`; key.push(k); let s = sum.get(k); if (!s) sum.set(k, (s = [0, 0, 0])); s[0] += N.getX(i); s[1] += N.getY(i); s[2] += N.getZ(i); }
	for (let i = 0; i < P.count; i++) { const s = sum.get(key[i]), l = Math.hypot(...s), o = l > 0.01 ? s.map((x) => x / l) : [N.getX(i), N.getY(i), N.getZ(i)]; out.set(o, i * 3); }
	const g = new T.BufferGeometry();
	g.setAttribute("position", P); g.setAttribute("sn", new T.BufferAttribute(out, 3));
	hulls.set(geo, g);
	return g;
}
function inked(parent, geo, back, plain) {
	const h = hullGeo(geo);
	parent.add(new T.Mesh(h, (hullMats.ink ??= hullMat(HULL.ink, LOOK.ink, LOOK.ink, 0))));
	if (!plain) parent.add(new T.Mesh(h, (hullMats[back] ??= hullMat(HULL.key, LOOK.keyLit, LOOK.keyShade, back))));
}
const satGeo = (() => { const b = new Bag(); b.add(new T.BoxGeometry(0.22, 0.22, 0.28), "#fff7ee"); for (const x of [-0.4, 0.4]) { b.add(new T.BoxGeometry(0.48, 0.03, 0.24), "#4b63c9", [x, 0, 0]); b.add(new T.BoxGeometry(0.03, 0.04, 0.24), "#ffd166", [x, 0, 0]); } b.add(gCyl(0.012, 0.012, 0.22, 5), "#33334a", [0, 0.11, 0]); b.add(gBall(0.045), "#f0502f", [0, 0.35, 0]); return b.geo(); })();
const TOON = new T.DataTexture(new Uint8Array(LOOK.ramp.flatMap((v) => [v, v, v, 255])), LOOK.ramp.length, 1);
TOON.minFilter = TOON.magFilter = T.NearestFilter; TOON.needsUpdate = true;
const planetMat = (o) => tone(new T.MeshToonMaterial({ vertexColors: true, gradientMap: TOON }), o);
const pad = (b, d, col, s) => b.at(seat(d, b.rad(d) - 0.04, 0, s), () => { b.add(gCyl(0.46, 0.5, 0.09, 24), "#fffaf2"); b.add(gTor(0.31, 0.04, 6, 28), col, [0, 0.09, 0], [1.5708, 0, 0]); });
const landSat = { value: 1 }, mat = planetMat({ rim: LOOK.rim, rimColor: LOOK.rimColor }), dull = planetMat({ rim: LOOK.rim, rimColor: LOOK.rimColor, sat: landSat });
function flatRing(r0, r1, color, opacity) {
	const g = new T.Group(), mesh = (a, b, c, o) => g.add(new T.Mesh(new T.RingGeometry(a, b, 110), new T.MeshBasicMaterial({ color: c, transparent: true, opacity: o, side: T.DoubleSide, depthWrite: false })));
	mesh(r0, r1, color, opacity);
	mesh(r0 - 0.035, r0 + 0.015, LOOK.ink, 1); mesh(r1 - 0.015, r1 + 0.035, LOOK.ink, 1);
	return g;
}
function razePlanet(id) {
	const old = worlds[id];
	if (!old) return;
	scene.remove(old.g);
	unhit(old.hit);
	old.body.geometry.dispose();
	delete worlds[id];
}
function buildPlanet(s, w) {
	const old = worlds[s.id];
	razePlanet(s.id);
	const { r, art, prog, seed } = w, i = seed, sat = { value: 1 }, g = new T.Group(), { x, z } = L.spots.get(s.id), color = sectorOf(s.id).color;
	const gap = v3(0.05, 0.25, 1).normalize();
	const blend = (a, b) => new T.Color(a).lerp(new T.Color(b), prog * 0.75);
	const look = w.site ? [blend("#c9c3d6", w.look[0]), blend("#a49cbb", w.look[1]), blend("#e6e2ef", w.look[2]), "crystal"] : w.look;
	const b = planetBag([look[0], look[1], look[2], look[3], w.look[4] * 0.95], r, { flats: [TOP, SITES[0], SITES[1]], detail: 15, off: i * 3.7, trees: w.site ? Math.round(prog * 8) : 22, ts: 1.4, band: art.band, caps: art.caps, hole: w.site && prog < 1 ? (d) => d.dot(gap) > mix(0.25, 0.8, prog) && hash3(Math.round(d.x * 5), Math.round(d.y * 5), Math.round(d.z * 5)) > 0.22 : null });
	const own = planetMat({ rim: LOOK.rim, rimColor: LOOK.rimColor, sat }), orbit = [], deco = [];
	if (w.site) {
		b.add(gBall(r * 0.78, 3), "#ff9d2e");
		for (let k = 0; k < 4; k++) { const d = v3(-0.8 + k * 0.28, 0.45 + (k % 2) * 0.15, 0.62).normalize(); b.at(seat(d, r * 1.03, 0, 1), () => { b.add(gBox(0.22, 0.04, 0.22), "#2a2348"); b.add(gCone(0.1, 0.34, 10), "#f0602f", [0, 0.04, 0]); b.add(gCyl(0.052, 0.07, 0.07, 10), "#fff", [0, 0.15, 0]); }); }
	} else pad(b, SITES[0], color, 1.2);
	b.at(seat(TOP, b.rad(TOP) - 0.04, 0, 1.55), () => landmark(b, s.id, w));
	const body = new T.Mesh(b.geo(), own);
	g.add(body); inked(g, body.geometry, 6);
	if (art.ring) {
		const tilt = new T.Group();
		tilt.rotation.set(-1.32, 0.3, 0);
		tilt.add(flatRing(r * 1.32, r * 1.54, art.ring, 0.94), flatRing(r * 1.6, r * 1.67, art.ring, 0.7));
		g.add(tilt);
	}
	if (art.sim) [[r * 1.42, "#ffffff", 1.38, 0.28], [r * 1.56, "#ff7a3d", 1.75, -0.42]].forEach(([R, c, rx, ry]) => { const t = new T.Mesh(new T.TorusGeometry(R, 0.05, 8, 110), new T.MeshBasicMaterial({ color: c })); t.rotation.set(rx, ry, 0); g.add(t); });
	const craft = (o) => { const c = new T.Group(); c.add(new T.Mesh(satGeo, own)); inked(c, satGeo, 1); c.scale.setScalar(1.2); g.add(c); orbit.push({ c, ...o }); };
	if (art.sim) craft({ r: r * 1.54, v: 0.7, a: 1, e: 0.35 });
	if (art.sat) craft({ r: r * 1.5, v: 0.4, a: i, e: -0.3 });
	if (w.site) {
		const cage = new T.LineSegments(new T.EdgesGeometry(new T.IcosahedronGeometry(r * 1.24, 1)), new T.LineBasicMaterial({ color: "#ffb52e", transparent: true, opacity: 1 - prog * 0.6 }));
		g.add(cage); orbit.push({ c: cage, r: 0, v: 0.12, a: 0, e: 0 });
		for (let k = 0; k < Math.ceil(3 * (1 - prog)); k++) { const t = new T.Mesh(new T.TorusGeometry(r * (1.3 + k * 0.06), 0.045, 6, 90), new T.MeshBasicMaterial({ color: k % 2 ? "#ff6a3d" : "#ffcf3d" })); t.rotation.set(1.57 + k * 0.5, k * 0.7, 0); g.add(t); }
		craft({ r: r * 1.45, v: w.busy ? 2.6 : 0.5, a: 0, e: 0.5 });
	} else {
		const cb = new Bag();
		for (let k = 0; k < 2; k++) { const a = k * 2.6 + i, d = v3(Math.cos(a) * 0.9, 0.35 * Math.sin(a * 1.7) - 0.15, Math.sin(a) * 0.9).normalize(); cb.at(seat(d, r * 1.17, a, r * 0.42), () => [[0, 0.16], [0.17, 0.11], [-0.16, 0.12]].forEach(([q, w]) => cb.add(gBall(w, 1), "#ffffff", [q, 0, 0], [0, 0, 0], [1, 0.62, 0.8]))); }
		const puffs = new T.Group(), pg = cb.geo();
		puffs.add(new T.Mesh(pg, own)); inked(puffs, pg, 0, true); g.add(puffs); orbit.push({ c: puffs, r: 0, v: -0.07 - (i % 4) * 0.015, a: 0, e: 0 });
	}
	for (let k = 0; k < (art.moons ?? 0); k++) { const mb = new Bag(); mb.add(gBall(r * (0.17 - k * 0.035), 2), shade(w.look[2], -0.05 * k)); const c = new T.Group(), mg = mb.geo(); c.add(new T.Mesh(mg, own)); inked(c, mg, 1); g.add(c); orbit.push({ c, r: r * (1.5 + k * 0.2), v: 0.34 - k * 0.07, a: i * 1.3 + k * 2.4, e: 0.25 - k * 0.3 }); }
	for (let n = 0; n < w.flags; n++) { const a = [2.65, 5.5, 4.2][n], d = v3(Math.cos(a) * 0.95, 0.8, Math.sin(a) * 0.6 + 0.1).normalize(), f = flagMesh(HUES[(n * 2 + i) % 6], own); f.applyMatrix4(seat(d, b.rad(d) - 0.04, 0, 0.95)); g.add(f); }
	g.traverse((o) => { if (o.material?.isMeshBasicMaterial || o.material?.isLineBasicMaterial) deco.push([o.material, o.material.color.clone()]); });
	const alarm = new T.Group(), a1 = new T.Mesh(new T.TorusGeometry(r * 1.5, 0.12, 10, 96), new T.MeshBasicMaterial({ color: LOOK.hold })), a2 = new T.Mesh(new T.TorusGeometry(r * 1.5, 0.06, 8, 96), new T.MeshBasicMaterial({ color: LOOK.hold, transparent: true, depthWrite: false }));
	a1.rotation.x = a2.rotation.x = Math.PI / 2;
	alarm.add(a1, a2, glow(r * 5.4, LOOK.hold, LOOK.glow)); alarm.position.y = -r * 0.8; alarm.visible = false; g.add(alarm);
	const hb = hit(new T.Mesh(new T.SphereGeometry(r * 1.12, 16, 12), new T.MeshBasicMaterial({ visible: false })), "station", s.id);
	g.add(hb);
	g.position.set(x, 0, z);
	scene.add(g);
	worlds[s.id] = { g, hit: hb, body, sat, alarm, a2, deco, orbit, pos: g.position, r, rad: b.rad, seed: i * 1.7, pop: old?.pop ?? 1, site: w.site, prog };
}
const earth = new T.Group(), earthOrbit = [];
{
	const b = planetBag(EARTH_LOOK, ER, { flats: [...PADS, HQ], detail: 28, trees: 64, ts: 1.5, off: 2.2 });
	PADS.forEach((d) => { b.at(seat(d, b.rad(d) - 0.05, 0, 2), () => { b.add(gCyl(0.38, 0.42, 0.09, 24), LOOK.ink); b.add(gTor(0.27, 0.035, 6, 28), "#ffa800", [0, 0.09, 0], [1.57, 0, 0]); b.add(gBox(0.06, 0.75, 0.06), "#f0602f", [-0.38, 0.05, -0.1]); }); });
	b.at(seat(HQ, b.rad(HQ.clone()) - 0.08, 0, 2), () => LANDMARK.earth(b));
	const body = new T.Mesh(b.geo(), dull);
	earth.add(body); inked(earth, body.geometry, 9);
	const deck = new Bag(), R = ER * 1.27, dy = -0.7;
	deck.add(new T.CylinderGeometry(R + 0.5, R + 0.36, 0.34, 96, 1, true), "#ff5a36", [0, dy - 0.17, 0]);
	deck.add(new T.CylinderGeometry(R - 0.5, R - 0.5, 0.34, 96, 1, true), "#ff5a36", [0, dy - 0.17, 0]);
	deck.add(new T.RingGeometry(R - 0.5, R + 0.5, 96).rotateX(-Math.PI / 2), "#fff8e8", [0, dy, 0]);
	for (let k = 0; k < 4; k++) { const a = k * 1.5708 + 0.78; deck.add(gBox(R - ER + 0.2, 0.12, 0.22), "#ff5a36", [Math.cos(a) * (ER + R) * 0.49, dy - 0.22, Math.sin(a) * (ER + R) * 0.49], [0, -a, 0]); }
	for (let k = 0; k < 8; k++) { const a = k * 0.7854; deck.add(gCyl(0.36, 0.39, 0.1, 24), LOOK.ink, [Math.sin(a) * R, dy, Math.cos(a) * R]); deck.add(gTor(0.24, 0.035, 6, 26), "#ffa800", [Math.sin(a) * R, dy + 0.1, Math.cos(a) * R], [1.5708, 0, 0]); }
	const dm = planetMat({ rim: 0, sat: landSat }), ring = new T.Group();
	dm.side = T.DoubleSide;
	ring.add(new T.Mesh(deck.geo(), dm));
	for (const q of [R - 0.5, R + 0.5]) { const e = new T.Mesh(new T.TorusGeometry(q, 0.035, 6, 120), new T.MeshBasicMaterial({ color: LOOK.ink })); e.rotation.x = Math.PI / 2; e.position.y = dy; ring.add(e); }
	earth.add(ring); earthOrbit.push(ring);
	const cb = new Bag();
	for (let k = 0; k < 7; k++) { const a = k * 0.9, e = [0.1, -0.45, 0.2, -0.3, 0.15, -0.5, -0.1][k], d = v3(Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)); cb.at(seat(d, ER * 1.13, a, 1), () => [[0, 0.34], [0.36, 0.23], [-0.34, 0.25]].forEach(([q, w]) => cb.add(gBall(w, 2), "#ffffff", [q, 0, 0], [0, 0, 0], [1, 0.55, 0.75]))); }
	const cg = cb.geo(), clouds = new T.Group();
	clouds.add(new T.Mesh(cg, dull)); inked(clouds, cg, 0, true);
	earth.add(clouds); earthOrbit.push(clouds);
	earth.add(hit(new T.Mesh(new T.SphereGeometry(ER, 20, 14), new T.MeshBasicMaterial({ visible: false })), "home", ""));
	scene.add(earth);
	worlds.earth = { pos: earth.position, r: ER, rad: b.rad };
}
function glow(size, color, opacity) {
	if (!glowTex) { const c = document.createElement("canvas"); c.width = c.height = 128; const x = c.getContext("2d"), g = x.createRadialGradient(64, 64, 4, 64, 64, 64); g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(0.5, "rgba(255,255,255,.45)"); g.addColorStop(1, "rgba(255,255,255,0)"); x.fillStyle = g; x.fillRect(0, 0, 128, 128); glowTex = new T.CanvasTexture(c); }
	const m = new T.Mesh(new T.PlaneGeometry(size, size), new T.MeshBasicMaterial({ map: glowTex, color, opacity, transparent: true, depthWrite: false }));
	m.rotation.x = -Math.PI / 2;
	return m;
}
const fleet = new Fleet({ mat, dotSize: LOOK.dot ?? 0.075, dotAlpha: 1, puff: LOOK.puff, trail: 32, ends: (m) => {
	const w = worlds[m.station], d = PADS[fleet.slot(m, "pad") % PADS.length], u = SITES[fleet.slot(m, "site") % SITES.length], x = v3().crossVectors(u, v3(0, 0, 1)).normalize(), fd = u.clone().addScaledVector(x, u.x > 0 ? 0.5 : -0.5).normalize();
	return { a: d.clone().multiplyScalar(worlds.earth.rad(d.clone()) + 0.14).add(earth.position), ua: d, b: u.clone().multiplyScalar(w.rad(u.clone()) + 0.1).add(w.pos), ub: u, lift: 9, drop: 6, s: LOOK.ship ?? 1.45, flag: { at: fd.clone().multiplyScalar(w.rad(fd.clone()) - 0.02).add(w.pos), up: fd } };
} });
const scr = (p) => [p.x, p.z * SINP - p.y * COSP];
const around = (id) => { const w = worlds[id], [x, y] = scr(w.pos); return [x - w.r * 1.75, x + w.r * 1.75, y - w.r - 2.6, y + w.r + 1.8]; };
function frame(boxes) {
	const p = HUD(), L0 = Math.min(...boxes.map((b) => b[0])), R0 = Math.max(...boxes.map((b) => b[1])), T0 = Math.min(...boxes.map((b) => b[2])), B0 = Math.max(...boxes.map((b) => b[3])), aw = VW - p.l - p.r, ah = VH - p.t - p.b, base = Math.max((R0 - L0) / aw, (B0 - T0) / ah, 10 / VH);
	const dial = VW > 900 ? { r: 270, t: VH - 262 } : null;
	let u, left, top;
	for (let zoom = 1; zoom < 1.4; zoom += 0.02) {
		u = base * zoom;
		const slackX = aw - (R0 - L0) / u, slackY = ah - (B0 - T0) / u;
		for (const [fx, fy] of [[0.5, 0.5], [0.75, 0.3], [1, 0]]) {
			left = p.l + slackX * fx;
			top = p.t + slackY * fy;
			if (!dial || !boxes.some((b) => left + (b[0] - L0) / u < dial.r && top + (b[3] - T0) / u > dial.t)) return { x: L0 + (VW / 2 - left) * u, z: (T0 + (VH / 2 - top) * u) / SINP, h: (u * VH) / 2 };
		}
	}
	return { x: L0 + (VW / 2 - left) * u, z: (T0 + (VH / 2 - top) * u) / SINP, h: (u * VH) / 2 };
}
const all = () => frame([...D().stations.map((s) => around(s.id)), around("earth"), ...sectors.filter((y) => !y.solo).map((y) => { const p = L.labels.get(y.id); return [p.x - 3, p.x + 3, p.z * SINP - 1.5, p.z * SINP]; })]);
let home = { x: 0, z: 0, h: 20 }, lens = false, sector = null, nudge = { x: 0, z: 0, k: 1 }, touched = false;
const rig = { t: v3(0, 0, home.z), h: home.h * 1.5, dx: 0, dy: 0 }, want = { t: v3(), h: home.h, dx: 0, dy: 0 };
function overview() { home = all(); lens = false; sector = null; touched = false; nav(); }
function fitHome() { if (touched) return; if (sector) home = frame(members(sector)); else if (!lens) home = all(); }
function nav() {
	$("#sky-nav").innerHTML = `<button data-act="map" aria-current="${!lens && !sector && !touched}">Whole map</button><button data-act="lens" aria-current="${lens}">Needs you <em>${host.needs()}</em></button>${host.navExtra()}`;
	$("#skyport").classList.toggle("lens", lens);
	paintDial();
}
const acts = {};
acts.map = () => { host.close(); overview(); };
acts.lens = () => {
	host.close();
	const bx = holds().filter((m) => worlds[m.station]).flatMap((m) => [around(m.station), ...(m.p ? [] : [around("earth")])]);
	if (!bx.length) return host.toast(host.needs() ? "Nothing on the map needs you. Check the bar below" : "Nothing needs you");
	lens = true; sector = null; home = frame(bx); nav();
};
acts.sector = (id) => { host.close(); if (!id) return overview(); lens = false; sector = id; touched = false; home = frame(members(id)); nav(); };
const members = (id) => sectors.find((y) => y.id === id)?.list.map((s) => around(s.id)) ?? [];
acts["sector-step"] = (d) => { const o = wedges.map(([id]) => id), i = o.indexOf(sector); acts.sector(o[i < 0 ? (+d > 0 ? 0 : o.length - 1) : (i + +d + o.length) % o.length]); };
const clampHome = () => { home.x = clamp(home.x, -L.reach - 4, L.reach + 4); home.z = clamp(home.z, -L.reach - 4, L.reach + 4); };
function zoomBy(f, px = 0, py = 0) {
	if (focal()) { nudge.k = clamp(nudge.k * f, 0.5, 2.4); return; }
	const a = home.h, b = clamp(a * f, 4.5, all().h * 1.15), d = a - b;
	home.x += px * d * (VW / VH); home.z -= (py * d) / SINP; home.h = b; touched = true; sector = null; lens = false; clampHome(); nav();
}
acts["zoom-in"] = () => zoomBy(0.75);
acts["zoom-out"] = () => zoomBy(1.34);
function panBy(x, z, hard) {
	if (focal()) { nudge.x += x; nudge.z += z; if (hard) { rig.t.x += x; rig.t.z += z; } return; }
	home.x += x; home.z += z; clampHome();
	if (hard) { rig.t.x = home.x; rig.t.z = home.z; }
	if (!touched || sector || lens) { touched = true; sector = null; lens = false; nav(); }
}
addEventListener("keydown", (e) => {
	if ($("#skyport").hidden || document.querySelector("dialog[open]") || e.target.matches?.("input, textarea, select") || e.ctrlKey || e.metaKey || e.altKey) return;
	const s = rig.h * 0.25, k = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s / SINP], ArrowDown: [0, s / SINP] }[e.key];
	if (k && !host.reading) { e.preventDefault(); panBy(...k); }
	else if (e.key === "+" || e.key === "=") zoomBy(0.75);
	else if (e.key === "-") zoomBy(1.34);
	else if (e.key === "0") acts.map();
	else if (+e.key >= 1 && wedges[+e.key - 1]) acts.sector(wedges[+e.key - 1][0]);
});
let layoutKey = "", lastDeck = null;
export function sync() {
	const stations = D().stations, fresh = lastDeck !== D();
	if (fresh) { Object.keys(worlds).filter((id) => id !== "earth").forEach(razePlanet); fleet.reset(); lastDeck = D(); layoutKey = ""; hover = null; }
	const key = JSON.stringify(stations.map((s) => [s.id, s.system, s.sim]));
	const moved = key !== layoutKey;
	if (moved) {
		layoutKey = key;
		sectors = sectorsOf(stations);
		L = layout(sectors);
		Object.keys(worlds).filter((id) => id !== "earth").forEach(razePlanet);
	}
	for (const s of stations) {
		const w = D().world(s), sig = JSON.stringify(w), old = worlds[s.id];
		const sec = sectorOf(s.id);
		if (sec.solo) sec.color = w.look[0];
		if (old?.sig === sig) continue;
		buildPlanet(s, w);
		worlds[s.id].sig = sig;
		if (old) {
			worlds[s.id].pop = old.site && !w.site ? 0.3 : 0.9;
			if (old.site) burst(s.id, w.site ? 14 : 70, w.site ? "#ffcf3d" : null);
		}
	}
	if (moved) { readDial(); VW = $("#skyport").clientWidth; VH = $("#skyport").clientHeight; if (VW) overview(); }
	if (lens && !holds().length) overview();
	nav();
}
export const overviewMap = () => overview();
export const calm = () => { nudge = { x: 0, z: 0, k: 1 }; };
function burst(id, n, col) { const w = worlds[id]; for (let i = 0; i < n; i++) { const d = v3(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.3).normalize(); fleet.cloud.add(w.pos.clone().addScaledVector(d, w.r), d.clone().multiplyScalar(3 + Math.random() * 4), 0.1, 1.6, col ?? HUES[i % 6], 0, 3); } }
function focal() {
	const view = host.view;
	if (!view) return null;
	if (view.type === "mission") {
		const m = flying().find((x) => x.id === view.id), s = m && fleet.ships.get(m.id);
		if (!s?.P) return null;
		const { at, up, s: k, q } = s.P, w = worlds[m.station];
		if (q.p > 0.7) return { p: w.pos.clone().lerp(at, 0.3), R: w.r * 1.5, c: w.pos, cr: w.r * 1.32 };
		return { p: at.clone().addScaledVector(up, 0.6 * k).lerp(earth.position, q.p < 0.02 ? 0.25 : 0), R: 3.7, c: at.clone().addScaledVector(up, 0.7 * k), cr: 1.5 };
	}
	if (view.type === "home") return { p: earth.position.clone(), R: ER * 1.35, c: earth.position, cr: ER * 1.42 };
	const w = worlds[view.station ?? view.id];
	if (!w || w === worlds.earth) return null;
	return { p: w.pos.clone().add(v3(0, 0.3, 0)), R: w.r * 1.5, c: w.pos, cr: w.r * 1.32 };
}
function aim() {
	const W = VW, HH = VH, f = focal();
	if (!f) { want.t.set(home.x, 0, home.z); want.h = home.h; want.dx = want.dy = 0; return; }
	const g = VW <= 900 ? { l: 0, r: 0, t: 60, b: HH * 0.54 } : freeRect(), rw = Math.max(200, W - g.l - g.r), rh = Math.max(120, HH - g.t - g.b);
	want.t.copy(f.p).add(v3(nudge.x, 0, nudge.z));
	want.h = ((f.R * HH) / ((LOOK.fill ?? 0.46) * Math.min(rw, rh))) * nudge.k;
	want.dx = g.l + rw / 2 - W / 2; want.dy = g.t + rh / 2 - HH / 2;
}
function ground() { const u = (rig.h * 2) / VH, [x, y] = scr(rig.t); return { x: x - rig.dx * u, z: (y - rig.dy * u) / SINP, w: (rig.h * VW) / VH, d: rig.h / SINP }; }
bindCanvas(cam, {
	drag: (dx, dy) => { const u = (rig.h * 2) / VH; panBy(-dx * u, (-dy * u) / SINP, true); },
	wheel: (e) => zoomBy(Math.exp(e.deltaY * 0.0013), (e.clientX / VW) * 2 - 1, 1 - (e.clientY / VH) * 2),
});
function dragMap(svg, perX, perZ) {
	let d = null;
	svg.addEventListener("pointerdown", (e) => { d = { x: e.clientX, y: e.clientY, on: false }; });
	svg.addEventListener("pointermove", (e) => {
		if (!d) return;
		const dx = e.clientX - d.x, dy = e.clientY - d.y;
		if (!d.on && Math.hypot(dx, dy) > 4) { d.on = true; svg.setPointerCapture(e.pointerId); if (host.view) host.close(); }
		if (d.on) { panBy(dx * perX(), dy * perZ(), true); d.x = e.clientX; d.y = e.clientY; }
	});
	const end = () => { if (d?.on) { svg.addEventListener("click", (e) => e.stopPropagation(), { capture: true, once: true }); } d = null; };
	svg.addEventListener("pointerup", end);
	svg.addEventListener("pointercancel", () => { d = null; });
	svg.addEventListener("pointerleave", () => { if (!d?.on) d = null; });
	svg.addEventListener("wheel", (e) => { e.preventDefault(); zoomBy(Math.exp(e.deltaY * 0.0013)); }, { passive: false });
}
const status = (s) => (holds().some((m) => m.station === s.id) ? "hold" : worlds[s.id].site ? "site" : flying().some((m) => m.station === s.id && !m.landed) ? "fly" : "idle");
const bearing = (x, z) => Math.atan2(x, -z);
const spring = { a: 0, v: 0 };
function swing(target, dt) { const d = Math.atan2(Math.sin(target - spring.a), Math.cos(target - spring.a)); spring.v += (d * 90 - spring.v * 11) * dt; spring.a += spring.v * dt; return (spring.a * 180) / Math.PI; }
const GREY = new T.Color("#4a4658");
const domBox = (q) => { const r = $(q)?.getBoundingClientRect(); const o = $("#skyport").getBoundingClientRect(); return r?.width ? { l: r.left - o.left, t: r.top - o.top, w: r.width, h: r.height } : null; };
let blocks = [], blockAt = 0;
function start(step) {
	sync();
	run(cam, (now, dt, w, h) => {
		aim();
		const k = ease(dt, 6.5);
		rig.t.lerp(want.t, k); rig.dx += (want.dx - rig.dx) * k; rig.dy += (want.dy - rig.dy) * k; rig.h *= Math.pow(want.h / rig.h, k);
		cam.top = rig.h; cam.bottom = -rig.h; cam.right = (rig.h * w) / h; cam.left = -cam.right;
		cam.position.copy(rig.t).addScaledVector(DIR, 150); cam.lookAt(rig.t);
		cam.setViewOffset(w, h, -rig.dx, -rig.dy, w, h);
		cam.updateMatrixWorld();
		const dim = lens && !host.view ? 0.12 : 1, need = new Set(holds().map((m) => m.station)), e5 = ease(dt, 6);
		landSat.value += (dim - landSat.value) * e5;
		for (const s of D().stations) {
			const x = worlds[s.id];
			if (!x) continue;
			const j = x.jump ? (now - x.jump) / 1000 : 9, nh = need.has(s.id);
			x.sat.value += ((nh ? 1 : dim) - x.sat.value) * e5;
			x.pop += (1 + (hover?.id === s.id ? 0.07 : 0) - x.pop) * ease(dt, 8);
			x.g.scale.setScalar(x.pop);
			x.g.position.y = (REDUCED ? 0 : Math.sin(now / 1500 + x.seed) * 0.08) - (j < 2 ? Math.sin(j * 10) * Math.exp(-j * 3) * 0.5 : 0);
			x.alarm.visible = nh;
			for (const [dm, base] of x.deco) dm.color.copy(GREY).lerp(base, x.sat.value);
			if (nh) { const p = REDUCED ? 0.3 : (now / 1500) % 1; x.a2.scale.setScalar(1 + p * 0.4); x.a2.material.opacity = 1 - p; }
			for (const o of x.orbit) { const a = o.a + (REDUCED ? 0 : now * 0.001 * o.v); o.c.position.set(Math.cos(a) * o.r, Math.sin(a) * o.r * o.e, Math.sin(a) * o.r); o.c.rotation.y = -a; }
		}
		if (!REDUCED) earthOrbit.forEach((o, i) => { o.rotation.y += dt * (i ? 0.05 : 0.09); });
		for (const m of flying()) if (m.flight && now - m.flight.t0 >= m.flight.dur) { const kind = m.flight.kind; m.flight = null; m.at = now; if (kind === "land") worlds[m.station].jump = now; host.arrived(m, kind); }
		fleet.update(now, dt, cam);
		for (const m of flying()) fleet.ships.get(m.id).body.material = dim < 1 && !isHold(m) ? dull : mat;
		if (now > blockAt) { blockAt = now + 120; blocks = ["#sky-fleet", "#sky-compass", "#sky-nav", "#sky-demo", "#sky-brand", ...(host.view ? [host.reading ? "#sky-reader" : "#sky-sheet"] : [])].map(domBox).filter(Boolean); }
		Tags.block = blocks;
		const p = HUD(), below = (o, r) => o.clone().addScaledVector(UPV, -r);
		const ppu = VH / (cam.top - cam.bottom);
		Tags.bodies = Object.values(worlds).map((x) => { const q = x.pos.clone().project(cam), r = x.r * ppu * 0.9, cx = (q.x * 0.5 + 0.5) * VW, cy = (0.5 - q.y * 0.5) * VH; return { l: cx - r, t: cy - r, w: r * 2, h: r * 2 }; });
		Tags.pad = { l: 14, r: 14, t: Math.min(p.t, 96), b: p.b };
		Tags.put("home", "port", "Mission Control", "home", "", below(earth.position, ER * 1.08), { below: true, prio: 65 });
		for (const y of sectors) if (!y.solo) { const p = L.labels.get(y.id); Tags.put("d:" + y.id, "dist", `<i style="background:${y.color}"></i>${esc(y.name)}`, "sector", y.id, v3(p.x, 0, p.z), { prio: 64, roam: true }); }
		for (const s of D().stations) { const x = worlds[s.id]; if (x) Tags.put("w:" + s.id, "isle" + (x.site ? " site" : "") + (need.has(s.id) ? " need" : ""), esc(s.id) + (s.sim ? "<small>Sim</small>" : ""), "station", s.id, below(x.pos, x.r + 0.22), { below: true, prio: need.has(s.id) ? 80 : 70 }); }
		fleet.tags(now, { lift: 0.1 });
		step?.(now, dt, w, h);
	});
}

{
	const sun = new T.DirectionalLight(...LOOK.sun);
	sun.position.copy(SUN).multiplyScalar(50);
	scene.add(new T.HemisphereLight(...LOOK.hemi), sun);
}
let wedges = [], MAP = 2.35;
function readDial() {
	MAP = 64 / L.reach;
	const tau = Math.PI * 2, mids = sectors.map((y) => { const pts = y.list.map((s) => L.spots.get(s.id)); return [y.id, bearing(pts.reduce((a, p) => a + p.x, 0), pts.reduce((a, p) => a + p.z, 0))]; }).sort((a, b) => a[1] - b[1]), n = mids.length;
	wedges = mids.map(([id, a], i) => {
		if (n === 1) return [id, a - Math.PI + 0.001, a + Math.PI - 0.001];
		const p = mids[(i + n - 1) % n][1] - (i ? 0 : tau), q = mids[(i + 1) % n][1] + (i === n - 1 ? tau : 0);
		return [id, (p + a) / 2 + 0.02, (a + q) / 2 - 0.02];
	});
}
const SKY = { uRes: { value: new T.Vector2() }, uC: { value: new T.Vector2() }, uH: { value: 16 }, uDpr: { value: 1 }, uT: { value: 0 }, uDim: { value: 1 } };
{
	const sky = new T.Mesh(new T.PlaneGeometry(2, 2), new T.ShaderMaterial({ uniforms: SKY, depthTest: false, depthWrite: false, vertexShader: "void main(){gl_Position=vec4(position.xy,1.,1.);}", fragmentShader: `
uniform vec2 uRes,uC;uniform float uH,uDpr,uT,uDim;
const float SP=${SINP.toFixed(5)};
float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y);}
float fb(vec2 p){float a=.5,s=0.;for(int i=0;i<4;i++){s+=a*vn(p);p=mat2(1.6,1.2,-1.2,1.6)*p+7.;a*=.5;}return s;}
float px(float v){return max(length(vec2(dFdx(v),dFdy(v)))*uDpr,1e-5);}
float ln(float d,float w){return clamp(w*.5+.5-abs(d),0.,1.);}
vec3 star(vec2 p,float cell,float size,float dens,float spark,vec3 a,vec3 b){vec2 id=floor(p/cell),f=p-(id+.5)*cell;float h=h21(id+.17);if(h>dens)return vec3(0.);vec2 d=abs(f-(vec2(h21(id+7.3),h21(id+13.7))-.5)*cell*.7);float k=h21(id+3.1),r=size*(.55+.75*k);float v=spark>.5?pow(sqrt(d.x)+sqrt(d.y),2.):length(d);float m=1.-smoothstep(r-.55,r+.55,v);float tw=.82+.18*sin(uT*(.5+k)+k*40.);return mix(a,b,h21(id+21.9))*m*(.3+.7*k)*tw;}
void main(){
vec2 fc=gl_FragCoord.xy/uDpr-uRes*.5;float u=uH*2./uRes.y;vec2 w=vec2(uC.x+fc.x*u,uC.y-fc.y*u/SP);vec2 s=vec2(w.x,w.y*SP);
float zs=pow(uH/16.,.14);vec2 pan=vec2(uC.x,-uC.y*SP);vec2 q1=fc*zs+pan*3.,q2=fc*zs+pan*6.,q3=fc*zs+pan*10.;vec2 nd=fc/uRes.y;vec3 col;
vec2 np=s*.034-vec2(pan.x,-pan.y)*.012+vec2(3.,1.);vec2 wq=vec2(fb(np+vec2(0.,3.)),fb(np+vec2(5.,1.)));float n=fb(np*1.1+wq*1.5);
float band=exp(-pow((s.y+s.x*.32+2.)/15.,2.));n*=.55+.55*band;
float v=clamp((n-.17)*11.,0.,4.99),id=floor(v),fr=v-id,pw=px(v);float lev=clamp(id-1.+clamp(fr/pw,0.,1.),0.,4.);
vec3 c0=vec3(.033,.041,.145),c1=vec3(.043,.053,.185),c2=vec3(.060,.066,.232),c3=vec3(.100,.076,.275),c4=vec3(.148,.092,.315);
col=lev<1.?mix(c0,c1,lev):lev<2.?mix(c1,c2,lev-1.):lev<3.?mix(c2,c3,lev-2.):mix(c3,c4,lev-3.);
col+=vec3(.55,.6,1.)*ln(min(fr,1.-fr)/pw,1.)*.075*step(.5,v)*uDim;
col+=star(q1,26.,.7,.35+.4*band,0.,vec3(.75,.8,1.),vec3(.95,.9,1.))*.5;col+=star(q2,110.,1.1,.5,0.,vec3(.85,.9,1.),vec3(1.,.9,.8))*.8;col+=star(q3+77.,210.,7.5,.45,1.,vec3(.85,.88,1.),vec3(1.,.93,.8))*.85;
float r=length(w),p=px(r),a=atan(w.x,-w.y),g=0.;
for(int i=0;i<6;i++){float R=9.+float(i)*8.;g=max(g,ln((r-R)/p,1.2)*step(.5,fract(a/6.28318*R*8.))*.3);}
col=mix(col,vec3(.72,.77,1.),g*uDim);
gl_FragColor=vec4(col+(h21(gl_FragCoord.xy)-.5)/255.,1.);}` }));
	sky.frustumCulled = false; sky.renderOrder = -10;
	scene.add(sky);
}
const arc = (a, b, r0, r1) => { const q = (t, r) => `${(Math.sin(t) * r).toFixed(1)} ${(-Math.cos(t) * r).toFixed(1)}`; return `M${q(a, r0)}L${q(a, r1)}A${r1} ${r1} 0 ${b - a > Math.PI ? 1 : 0} 1 ${q(b, r1)}L${q(b, r0)}A${r0} ${r0} 0 ${b - a > Math.PI ? 1 : 0} 0 ${q(a, r0)}Z`; };
$("#sky-compass").innerHTML = `<output id="sky-where"></output><svg width="196" height="196" viewBox="-100 -100 200 200" role="group" aria-label="Sector dial"><defs><clipPath id="sky-lensclip"><circle r="69"/></clipPath><radialGradient id="sky-face"><stop offset="0" stop-color="#222871"/><stop offset="1" stop-color="#171b50"/></radialGradient></defs><circle r="98" fill="#12163f" stroke="#aab4ff" stroke-width="2.5"/>${Array.from({ length: 60 }, (_, i) => `<path d="M0 ${i % 5 ? -92 : -94}V-87" stroke="#eef0ff" stroke-opacity="${i % 5 ? 0.35 : 0.9}" stroke-width="${i % 5 ? 1 : 2}" transform="rotate(${i * 6})"/>`).join("")}<g id="sky-needle"><path d="M0-97l8 15h-16z" fill="#ffb000" stroke="#1c1238" stroke-width="2"/></g><circle r="73" fill="url(#sky-face)" stroke="#aab4ff" stroke-width="2"/><g id="sky-wedges"></g><g clip-path="url(#sky-lensclip)"><rect id="sky-lensbox" rx="4" fill="#ffffff" fill-opacity=".1" stroke="#ffffff" stroke-width="2.200" pointer-events="none"/></g><g id="sky-dots" pointer-events="none"></g><g id="sky-ships" pointer-events="none"></g><g data-act="map" role="button" aria-label="Whole map"><circle r="13" fill="#1c1238" stroke="#fff8e8" stroke-width="1.5"/><text y="4" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">All</text></g></svg><div class="keys"><button data-act="zoom-in" aria-label="Zoom in">+</button><button data-act="zoom-out" aria-label="Zoom out">−</button></div><div class="turns"><button data-act="sector-step" data-id="-1" aria-label="Previous sector">‹</button><button data-act="sector-step" data-id="1" aria-label="Next sector">›</button></div>`;
function paintDial() {
	$("#sky-wedges").innerHTML = wedges.map(([id, a, b]) => { const y = sectors.find((q) => q.id === id); return `<path d="${arc(a, b, 15, 71)}" fill="${y.color}" fill-opacity="${sector === id ? 0.95 : 0.5}" data-act="sector" data-id="${esc(id)}" role="button" aria-label="${esc(y.name)}"><title>${esc(y.name)}</title></path>`; }).join("");
	$("#sky-dots").innerHTML = D().stations.map((s) => { const k = status(s), { x, z } = L.spots.get(s.id); return `<circle class="${k}" cx="${x * MAP}" cy="${z * MAP}" r="${k === "hold" ? 6.5 : 4}"/>`; }).join("");
	$("#sky-where").textContent = sector ? sectors.find((y) => y.id === sector)?.name ?? "" : lens ? "Needs you" : touched ? "Free view" : "Whole map";
}
dragMap($("#sky-compass svg"), () => 1 / MAP / 0.98, () => 1 / MAP / 0.98);
export function startMap(h) {
	host = h;
	start(frameStep);
	return acts;
}
function frameStep(now, dt) {
	const g = ground(), fat = clamp(Math.pow(17 / rig.h, 0.7), 1, 2);
	HULL.res.value.set(VW, VH); HULL.ink.value = LOOK.inkPx * fat; HULL.key.value = LOOK.inkPx * fat + LOOK.keyPx;
	SKY.uRes.value.set(VW, VH); SKY.uC.value.set(g.x, g.z); SKY.uH.value = rig.h; SKY.uDpr.value = renderer.getPixelRatio(); SKY.uT.value = REDUCED ? 0 : now / 1000; SKY.uDim.value += ((lens && !host.view ? 0.35 : 1) - SKY.uDim.value) * ease(dt, 6);
	const w = Math.min(g.w * 2, 80) * MAP, d = Math.min(g.d * 2, 80) * MAP, far = Math.hypot(g.x, g.z) > 5;
	const r = $("#sky-lensbox");
	r.style.opacity = w > 125 ? 0 : 1;
	r.setAttribute("x", g.x * MAP - w / 2); r.setAttribute("y", g.z * MAP - d / 2); r.setAttribute("width", w); r.setAttribute("height", d);
	$("#sky-needle").setAttribute("transform", `rotate(${swing(far ? bearing(g.x, g.z) : 0, dt).toFixed(1)})`);
	$("#sky-ships").innerHTML = flying().filter((m) => m.flight).map((m) => { const p = fleet.ships.get(m.id)?.P?.at; return p ? `<circle cx="${(p.x * MAP).toFixed(1)}" cy="${(p.z * MAP).toFixed(1)}" r="5" fill="${m.color}" stroke="#fff" stroke-width="2"/>` : ""; }).join("");
}
