import assert from "node:assert/strict";
import { test } from "node:test";
import { checkEnvironment } from "./environment.ts";

test("keeps the platform base and declared names, and drops everything else", () => {
  const env = checkEnvironment(
    { PATH: "/bin", HOME: "/home/a", GITHUB_TOKEN: "secret", AWS_SECRET_ACCESS_KEY: "secret", NODE_ENV: "test" },
    ["NODE_ENV"],
    "linux",
  );
  assert.deepEqual(env, { PATH: "/bin", HOME: "/home/a", NODE_ENV: "test" });
});

test("on POSIX, names are case-sensitive", () => {
  const env = checkEnvironment({ PATH: "/bin", path: "/evil" }, [], "darwin");
  assert.deepEqual(env, { PATH: "/bin" });
});

test("on Windows, names match regardless of case and keep their original spelling", () => {
  const env = checkEnvironment(
    { Path: "C:\\bin", SystemRoot: "C:\\Windows", ComSpec: "cmd.exe", GH_TOKEN: "secret", npm_config_cache: "c" },
    ["NPM_CONFIG_CACHE"],
    "win32",
  );
  assert.deepEqual(env, { Path: "C:\\bin", SystemRoot: "C:\\Windows", ComSpec: "cmd.exe", npm_config_cache: "c" });
});
