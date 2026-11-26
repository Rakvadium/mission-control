const BASE: Record<"win32" | "posix", readonly string[]> = {
  win32: [
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "WINDIR",
    "SYSTEMDRIVE",
    "COMSPEC",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMFILES",
    "PROGRAMDATA",
  ],
  posix: ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "SHELL", "USER"],
};

export function checkEnvironment(
  source: Readonly<Record<string, string | undefined>>,
  declared: readonly string[],
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const windows = platform === "win32";
  const allowed = new Set(
    [...BASE[windows ? "win32" : "posix"], ...declared].map((name) => (windows ? name.toUpperCase() : name)),
  );
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && allowed.has(windows ? name.toUpperCase() : name)) {
      env[name] = value;
    }
  }
  return env;
}
