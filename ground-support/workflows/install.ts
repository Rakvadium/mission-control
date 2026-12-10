import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const workflowsDir = process.env.T3CODE_WORKFLOWS ?? join(homedir(), ".t3", "workflows");
mkdirSync(workflowsDir, { recursive: true });
const stamp = Date.now();

for (const name of ["mission.ts", "commission.ts"]) {
  const source = resolve(import.meta.dirname, name);
  const target = join(workflowsDir, name);
  writeFileSync(target, `export { default } from ${JSON.stringify(`${pathToFileURL(source).href}?v=${stamp}`)};\n`);
  console.log(`installed Mission Control workflow at ${target} -> ${source}`);
}
