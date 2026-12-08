import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ItemError } from "./items.ts";
import { answerWorkflowHold, listWorkflowQuestions, showWorkflowRun } from "./workflows.ts";

type Call = { readonly argv: string[] };

function fakeT3(behavior: string): { cli: string; dir: string; calls: () => Call[] } {
  const dir = mkdtempSync(join(tmpdir(), "fake-t3-wf-"));
  const log = join(dir, "calls.jsonl");
  const script = join(dir, "fake-t3.cjs");
  writeFileSync(
    script,
    `const fs=require("fs");const a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({argv:a})+"\\n");${behavior}`,
  );
  const cli = join(dir, process.platform === "win32" ? "t3.cmd" : "t3");
  if (process.platform === "win32") {
    writeFileSync(cli, `@"${process.execPath}" "${script}" %*\r\n`);
  } else {
    writeFileSync(cli, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(cli, 0o755);
  }
  return {
    cli,
    dir,
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Call) : []),
  };
}

function baseEnv(cli?: string): Record<string, string> {
  const home = mkdtempSync(join(tmpdir(), "no-t3-wf-"));
  const keep = Object.fromEntries(["SystemRoot", "ComSpec", "PATHEXT"].flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key]!]])));
  return { ...keep, PATH: "", HOME: home, USERPROFILE: home, ...(cli ? { T3CODE_CLI_PATH: cli } : {}) };
}

test("listWorkflowQuestions reads pending T3 Holds and returns [] when T3 is unavailable", async () => {
  const questions = [{ runId: "run-1", name: "land-hold-1", request: { kind: "land", title: "Go to land?", choices: ["Go", "Abort"] }, askedAt: "2026-12-08T00:00:00Z" }];
  const t3 = fakeT3(`if(a[1]==="questions")process.stdout.write(${JSON.stringify(JSON.stringify(questions))});`);
  const list = await listWorkflowQuestions(t3.dir, baseEnv(t3.cli));
  assert.deepEqual(list, questions);
  assert.deepEqual(await listWorkflowQuestions(t3.dir, baseEnv()), []);
});

test("showWorkflowRun fetches run status and steps, and rejects unsafe run ids", async () => {
  const runView = {
    run: { runId: "run-1", workflow: "mission", title: "Mission m-1", status: "waiting", detail: "pre-launch", startedAt: "2026-12-08T00:00:00Z", updatedAt: "2026-12-08T00:01:00Z", endedAt: null },
    steps: [{ name: "dock", kind: "step", status: "completed", threadId: null, startedAt: "2026-12-08T00:00:00Z", endedAt: "2026-12-08T00:00:05Z" }],
  };
  const t3 = fakeT3(`if(a[1]==="show")process.stdout.write(${JSON.stringify(JSON.stringify(runView))});`);
  assert.deepEqual(await showWorkflowRun(t3.dir, baseEnv(t3.cli), "run-1"), runView);
  await assert.rejects(() => showWorkflowRun(t3.dir, baseEnv(t3.cli), "../bad"), ItemError);
});

test("answerWorkflowHold signals a waiting workflow Hold with choice and optional reason", async () => {
  const t3 = fakeT3(`if(a[1]==="signal")process.stdout.write("Delivered.\\n");`);
  const out = await answerWorkflowHold(t3.dir, baseEnv(t3.cli), { runId: "run-1", wait: "pre-launch", choice: "Reject", reason: "too broad" });
  assert.deepEqual(out, { delivered: true, runId: "run-1", wait: "pre-launch", choice: "Reject" });
  const call = t3.calls()[0]?.argv ?? [];
  assert.deepEqual(call.slice(0, 6), ["workflow", "signal", "--run", "run-1", "--wait", "pre-launch"]);
  assert.deepEqual(JSON.parse(call[6] ?? "{}"), { choice: "Reject", reason: "too broad" });
  await assert.rejects(() => answerWorkflowHold(t3.dir, baseEnv(t3.cli), { runId: "run-1", wait: "pre-launch", choice: "" }), ItemError);
});
