import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const workflowsDir = process.env.T3CODE_WORKFLOWS ?? join(homedir(), ".t3", "workflows");
const source = resolve(import.meta.dirname, "mission.ts");
const target = join(workflowsDir, "mission.ts");

mkdirSync(workflowsDir, { recursive: true });
writeFileSync(target, `export { default } from ${JSON.stringify(`${pathToFileURL(source).href}?v=${Date.now()}`)};\n`);
console.log(`installed Mission Control workflow at ${target} -> ${source}`);
