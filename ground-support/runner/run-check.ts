import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, extname, resolve } from "node:path";
import type { Readable } from "node:stream";

export type Check = {
  readonly name: string;
  readonly argv: readonly [string, ...string[]];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly outputCapBytes: number;
  readonly input?: string;
};

export type Output = {
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
};

type Ran = { readonly name: string; readonly durationMs: number; readonly output: Output };

export type CheckResult =
  | (Ran & { readonly outcome: "passed" })
  | (Ran & { readonly outcome: "failed"; readonly exitCode: number | null; readonly signal: string | null })
  | (Ran & { readonly outcome: "timed-out" })
  | { readonly name: string; readonly outcome: "not-started"; readonly reason: string };

type Launch = {
  readonly file: string;
  readonly args: readonly string[];
  readonly verbatim: boolean;
};

const KILL_GRACE_MS = 2000;
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

export function runCheck(check: Check): Promise<CheckResult> {
  const launch = planLaunch(check);
  if (typeof launch === "string") {
    return Promise.resolve({ name: check.name, outcome: "not-started", reason: launch });
  }
  return execute(check, launch);
}

function planLaunch(check: Check): Launch | string {
  const [command, ...args] = check.argv;
  if (process.platform !== "win32") {
    return { file: command, args, verbatim: false };
  }
  const resolved = resolveWindowsCommand(command, check.env, check.cwd);
  if (resolved === undefined) {
    return `command not found: ${command}`;
  }
  if (!/\.(cmd|bat)$/i.test(resolved)) {
    return { file: resolved, args, verbatim: false };
  }
  const line = [resolved.replace(CMD_META, "^$1"), ...args.map(quoteForCmdShim)].join(" ");
  return {
    file: process.env.ComSpec ?? "cmd.exe",
    args: ["/d", "/s", "/c", `"${line}"`],
    verbatim: true,
  };
}

function resolveWindowsCommand(
  command: string,
  env: Readonly<Record<string, string>>,
  cwd: string,
): string | undefined {
  const extensions = (envValue(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  const directories = /[\\/]/.test(command) ? [cwd] : (envValue(env, "PATH") ?? "").split(delimiter);
  for (const directory of directories.filter(Boolean)) {
    const base = resolve(directory, command);
    const candidates = extname(base) === "" ? extensions.map((extension) => base + extension) : [base];
    const found = candidates.find((candidate) => existsSync(candidate));
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

function envValue(env: Readonly<Record<string, string>>, key: string): string | undefined {
  const match = Object.keys(env).find((name) => name.toUpperCase() === key);
  return match === undefined ? undefined : env[match];
}

function quoteForCmdShim(arg: string): string {
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
  return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
}

function execute(check: Check, launch: Launch): Promise<CheckResult> {
  return new Promise((settle) => {
    const started = performance.now();
    const child = spawn(launch.file, launch.args, {
      cwd: check.cwd,
      env: check.env,
      stdio: [check.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
      windowsVerbatimArguments: launch.verbatim,
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(check.input);
    const stdout = capture(child.stdout!, check.outputCapBytes);
    const stderr = capture(child.stderr!, check.outputCapBytes);
    let timedOut = false;
    let settled = false;
    const timers: NodeJS.Timeout[] = [];

    const finish = (result: CheckResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      timers.forEach(clearTimeout);
      settle(result);
    };

    timers.push(
      setTimeout(() => {
        timedOut = true;
        killTree(child, "SIGTERM");
        timers.push(
          setTimeout(() => {
            killTree(child, "SIGKILL");
            child.stdin?.destroy();
            child.stdout!.destroy();
            child.stderr!.destroy();
          }, KILL_GRACE_MS),
        );
      }, check.timeoutMs),
    );

    child.on("error", (error) => {
      if (child.pid === undefined) {
        finish({ name: check.name, outcome: "not-started", reason: error.message });
      }
    });

    child.on("close", (exitCode, signal) => {
      const ran: Ran = {
        name: check.name,
        durationMs: Math.round(performance.now() - started),
        output: {
          stdout: stdout.text(),
          stderr: stderr.text(),
          truncated: stdout.truncated() || stderr.truncated(),
        },
      };
      if (timedOut) {
        finish({ ...ran, outcome: "timed-out" });
      } else if (exitCode === 0) {
        finish({ ...ran, outcome: "passed" });
      } else {
        finish({ ...ran, outcome: "failed", exitCode, signal });
      }
    });
  });
}

function capture(stream: Readable, capBytes: number): { text: () => string; truncated: () => boolean } {
  const chunks: Buffer[] = [];
  let kept = 0;
  let dropped = false;
  stream.on("data", (chunk: Buffer) => {
    const room = capBytes - kept;
    if (chunk.length > room) {
      dropped = true;
    }
    if (room > 0) {
      const slice = chunk.subarray(0, room);
      chunks.push(slice);
      kept += slice.length;
    }
  });
  return {
    text: () => Buffer.concat(chunks).toString("utf8"),
    truncated: () => dropped,
  };
}

function killTree(child: ChildProcess, signal: "SIGTERM" | "SIGKILL"): void {
  if (child.pid === undefined) {
    return;
  }
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
      throw error;
    }
  }
}
