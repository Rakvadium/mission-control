import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const FILES: Record<string, string> = {
  "AGENTS.md": [
    "# Mission Control",
    "",
    "## CAPCOM",
    "",
    "1. **Intake.** Use the `bug-fix` Profile. Ask the Flight Director.",
    "2. **Brief.** Fill in `templates/mission-brief.md`.",
    "3. **Dock.** Run `mc dock <station> <mission-id>`, then hand the Crew `flight-rules/`. On a Sim Station, stop.",
    "4. **Missing.** Run `mc launch` and read `templates/gone.md`.",
    "",
    "## Changing Mission Control",
    "",
    "Mentions `mc approve` outside any step.",
    "",
  ].join("\n"),
  "ground-support/crew-roster.json": JSON.stringify({
    capcom: { provider: "google", harness: "antigravity", model: "gemini" },
    crew: { provider: "anthropic", harness: "claude-code", model: "opus" },
  }),
  "ground-support/runner/cli.ts": "const USAGE = `usage:\n  mc dock <station> <mission-id>\n  mc approve <mission-id>\n  mc sim-reset <station> <scenario>`;\n",
  "ground-support/runner/submit.ts": "export {};\n",
  "flight-rules/no-secrets.md": "# No secrets\n\nNever commit a secret.\n\n**Non-Waivable.**\n\n**Enforced by:** a scan.\n",
  "flight-rules/land-on-go.md": "# Land only on Go\n\nThe Crew lands nothing without the Flight Director.\n\n**Enforced by:** the runner, through `mc approve`.\n",
  "modules/principles/principle-prove-it-works/SKILL.md": "---\nname: principle-prove-it-works\ndescription: \"Verify the real thing.\"\n---\n\n# Prove It Works\n\nSee [the rule](../../../flight-rules/no-secrets.md).\n",
  "modules/principles/principle-misnamed/SKILL.md": "---\nname: principle-other\ndescription: \"Wrong name.\"\n---\n\n# Misnamed\n\nLinks to [nothing](missing.md).\n",
  "modules/roles/crew.md": "# Crew\n\nRead [Prove It Works](../principles/principle-prove-it-works/SKILL.md), then run submit.ts.\n",
  "modules/procedures/bug-fix.md": "# Bug-fix procedure\n\nHow the Crew flies the [bug-fix Profile](../../profiles/bug-fix.md). Apply principle-prove-it-works and run submit.ts.\n",
  "profiles/bug-fix.md": "# Bug fix\n\nUse for bugs. Fill in the pre-launch packet.\n\n**Procedure:** [modules/procedures/bug-fix.md](../modules/procedures/bug-fix.md)\n",
  "stations/sim-station.md": "# sim-station\n\nThe Sim Station.\n\n**Commissioned:** Yes.\n\n```json\n{ \"sim\": true }\n```\n",
  "stations/plain.md": "# plain\n\nA Station.\n\n**Commissioned:** No.\n",
  "templates/mission-brief.md": "# Mission Brief\n\nCAPCOM writes this.\n",
  "templates/pre-launch-packet.md": "# Pre-launch packet\n\nThe Crew writes this.\n",
};

export function fixtureRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "mc-studio-"));
  for (const [rel, content] of Object.entries(FILES)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return root;
}
