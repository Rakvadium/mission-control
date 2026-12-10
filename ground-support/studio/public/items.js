export const CONFLICT = "This file changed on disk since you opened it";
export const events = new EventSource("/api/events");
window.addEventListener("pagehide", () => events.close());

export const KIND_NAMES = {
	rule: "Flight Rule",
	principle: "Principle",
	procedure: "Procedure",
	profile: "Profile",
	station: "Station",
	template: "Template",
};

export const KIND_HINTS = {
	rule: ["Rule text", "Creates flight-rules/<name>.md with the rule, its Non-Waivable flag and what enforces it."],
	principle: ["Description: when to apply it", "Creates modules/principles/principle-<name>/SKILL.md with name and description frontmatter. Every Flight Kit packs it."],
	procedure: ["Description", "Creates modules/procedures/<name>.md."],
	profile: ["Description: when to use it", "Creates profiles/<name>.md with a Stages table and the json block the runner reads."],
	station: ["Description", "Creates stations/<name>.md, not commissioned, with an empty json block for the runner to fill in."],
	template: ["Description: who writes it and when", "Creates templates/<name>.md with an empty text block."],
};

async function call(url, init) {
	const res = await fetch(url, init);
	return { ...(await res.json()), ok: res.ok, conflict: res.status === 409 };
}

const sendJson = (method, body) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const fileUrl = (path) => `/api/file?path=${encodeURIComponent(path)}`;

export const readFile = (path) => call(fileUrl(path));
export const saveFile = (path, content, baseHash) => call(fileUrl(path), sendJson("PUT", { content, baseHash }));
export const createItem = (fields) => call("/api/items", sendJson("POST", fields));
export const deleteItem = (id) => call(`/api/items?id=${encodeURIComponent(id)}`, { method: "DELETE" });
export const checkStation = (name) => call("/api/stations/check", sendJson("POST", { name }));
export const attachStation = (fields) => call("/api/stations/attach", sendJson("POST", fields));
export const commissionStation = (name) => call("/api/stations/commission", sendJson("POST", { name }));
export const listRepos = () => call("/api/github/repos");
export const launchMission = (fields) => call("/api/launch", sendJson("POST", fields));
export const launchCommissioning = (station) => call("/api/launch/commission", sendJson("POST", { station }));
export const launchUpkeep = (id) => call("/api/launch/upkeep", sendJson("POST", { id }));
export const messageCapcom = (threadId, text) => call("/api/launches/message", sendJson("POST", { threadId, text }));
export const showThread = (id) => call(`/api/launches/thread?id=${encodeURIComponent(id)}`);
export const setRocketColor = (missionId, color) => call("/api/prefs/rocket", sendJson("PUT", { missionId, color }));
export const setProposalState = (id, state) => call("/api/proposals", sendJson("PUT", { id, state }));
export const listQuestions = () => call("/api/workflows/questions");
export const showWorkflow = (id) => call(`/api/workflows/run?id=${encodeURIComponent(id)}`);
export const signalWorkflow = (fields) => call("/api/workflows/signal", sendJson("POST", fields));
export const voiceStatus = () => call("/api/voice/status");
export const createVoiceSession = (fields) => call("/api/voice/session", sendJson("POST", fields));
export const sampleVoice = (voice) => call("/api/voice/sample", sendJson("POST", { voice }));
export const runVoiceTool = (name, args) => call("/api/voice/tool", sendJson("POST", { name, args }));
export const getRefit = () => call("/api/refit");
export const startRefit = (fields) => call("/api/refit/start", sendJson("POST", fields));
export const iterateRefit = (fields) => call("/api/refit/iterate", sendJson("POST", fields));
export const undoRefit = () => call("/api/refit/undo", sendJson("POST", {}));
export const verifyRefit = () => call("/api/refit/verify", sendJson("POST", {}));
export const openRefitPr = (fields = {}) => call("/api/refit/pr", sendJson("POST", fields));
export const landRefit = () => call("/api/refit/land", sendJson("POST", {}));
export const discardRefit = () => call("/api/refit/discard", sendJson("POST", {}));
