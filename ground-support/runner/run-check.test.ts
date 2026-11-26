import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { type Check, runCheck } from "./run-check.ts";

const node = process.execPath;

function scratch(): string {
  return mkdtempSync(join(tmpdir(), "runner-test-"));
}

function minimalEnv(extra: Record<string, string> = {}): Record<string, string> {
  const keep = ["PATH", "Path", "SystemRoot", "ComSpec", "PATHEXT", "TEMP", "TMP", "HOME"];
  const env: Record<string, string> = {};
  for (const key of keep) {
    const value = process.env[key];
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return { ...env, ...extra };
}

function check(argv: Check["argv"], overrides: Partial<Check> = {}): Check {
  return {
    name: "test",
    argv,
    cwd: scratch(),
    env: minimalEnv(),
    timeoutMs: 10_000,
    outputCapBytes: 64 * 1024,
    ...overrides,
  };
}

test("a command that exits 0 passes and its output is captured", async () => {
  const result = await runCheck(check([node, "-e", "console.log('hello'); console.error('warn')"]));
  assert.equal(result.outcome, "passed");
  assert.ok(result.outcome === "passed");
  assert.equal(result.output.stdout.trim(), "hello");
  assert.equal(result.output.stderr.trim(), "warn");
  assert.equal(result.output.truncated, false);
});

test("a non-zero exit fails with its exit code", async () => {
  const result = await runCheck(check([node, "-e", "process.exit(3)"]));
  assert.ok(result.outcome === "failed");
  assert.equal(result.exitCode, 3);
});

test("a missing command does not start", async () => {
  const result = await runCheck(check(["mission-control-no-such-command"]));
  assert.equal(result.outcome, "not-started");
});

test("output beyond the cap is dropped and marked truncated", async () => {
  const result = await runCheck(
    check([node, "-e", "process.stdout.write('x'.repeat(200000))"], { outputCapBytes: 1000 }),
  );
  assert.ok(result.outcome === "passed");
  assert.equal(result.output.stdout.length, 1000);
  assert.equal(result.output.truncated, true);
});

test("the child sees only the environment it was given", async () => {
  process.env.MISSION_CONTROL_TEST_SECRET = "leak";
  try {
    const result = await runCheck(
      check([node, "-e", "console.log(JSON.stringify([process.env.MISSION_CONTROL_TEST_SECRET ?? null, process.env.ALLOWED]))"], {
        env: minimalEnv({ ALLOWED: "yes" }),
      }),
    );
    assert.ok(result.outcome === "passed");
    assert.deepEqual(JSON.parse(result.output.stdout), [null, "yes"]);
  } finally {
    delete process.env.MISSION_CONTROL_TEST_SECRET;
  }
});

test("a timeout kills the whole process tree, grandchildren included", async () => {
  const dir = scratch();
  const pidFile = join(dir, "grandchild.pid");
  const grandchild = join(dir, "grandchild.cjs");
  writeFileSync(grandchild, `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`);
  const parent = process.platform === "win32" ? join(dir, "parent.cmd") : join(dir, "parent.sh");
  if (process.platform === "win32") {
    writeFileSync(parent, `@"${node}" "${grandchild}"\r\n`);
  } else {
    writeFileSync(parent, `#!/bin/sh\n"${node}" "${grandchild}"\n`);
    chmodSync(parent, 0o755);
  }

  const result = await runCheck(check([parent], { cwd: dir, timeoutMs: 1500 }));

  assert.equal(result.outcome, "timed-out");
  assert.equal(existsSync(pidFile), true, "the grandchild must have started before the timeout");
  const pid = Number(readFileSync(pidFile, "utf8"));
  const alive = (): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ESRCH";
    }
  };
  for (let attempt = 0; attempt < 20 && alive(); attempt += 1) {
    await sleep(100);
  }
  assert.equal(alive(), false);
});

test("a script shim on PATH receives every argument unchanged", async () => {
  const dir = scratch();
  const printer = join(dir, "print.cjs");
  writeFileSync(printer, "process.stdout.write(JSON.stringify(process.argv.slice(2)));");
  if (process.platform === "win32") {
    writeFileSync(join(dir, "shim.cmd"), `@"${node}" "${printer}" %*\r\n`);
  } else {
    writeFileSync(join(dir, "shim"), `#!/bin/sh\nexec "${node}" "${printer}" "$@"\n`);
    chmodSync(join(dir, "shim"), 0o755);
  }
  const args = ["plain", "two words", 'quote"inside', "a&b|c", "100%", "^caret", "trailing\\", "(paren)", ""];
  const env = minimalEnv();
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  env[pathKey] = `${dir}${process.platform === "win32" ? ";" : ":"}${env[pathKey] ?? ""}`;

  const result = await runCheck(check(["shim", ...args], { env }));

  assert.ok(result.outcome === "passed", JSON.stringify(result));
  assert.deepEqual(JSON.parse(result.output.stdout), args);
});
