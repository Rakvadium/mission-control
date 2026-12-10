# caleb-mills-dev

The Flight Director's portfolio site. Next.js and TypeScript. Formerly `Portfolio-NextJS`.

**Commissioned:** Yes, on 2026-11-26.

The runner reads this block. Each check runs separately, with its own timeout, so a failure names the check that failed. The Storybook tests need Playwright browsers. `secret-scan` needs `gitleaks` on the PATH. `station-verification` runs `npm run verify`, which serves the build from the `build` check and drives it in Chrome; set `CHROME` where Chrome isn't at its default Windows path. `testPaths` lists the files that count as tests for the Reproduce gate, and a check's `cases` command runs one named test through `scripts/test-case.mjs` (exit 0 passed, 10 failed, 11 no match, 12 setup error).

```json
{
  "repository": "Rakvadium/caleb-mills-dev",
  "path": "C:\\Users\\xenos\\Programming\\caleb-mills-dev",
  "baseBranch": "main",
  "env": ["CHROME", "CHROME_PATH"],
  "testPaths": ["**/*.stories.tsx", "**/*.test.ts"],
  "setup": [
    { "name": "install", "argv": ["npm", "ci"], "timeoutMs": 600000 }
  ],
  "checks": [
    { "name": "secret-scan", "argv": ["gitleaks", "git", "--no-banner", "--redact", "--log-opts=origin/main..HEAD", "."], "timeoutMs": 120000 },
    { "name": "typecheck", "argv": ["npm", "run", "typecheck"], "timeoutMs": 300000 },
    { "name": "lint", "argv": ["npm", "run", "lint"], "timeoutMs": 300000 },
    { "name": "unit-tests", "argv": ["npm", "test"], "timeoutMs": 300000, "cases": ["node", "scripts/test-case.mjs", "unit"] },
    { "name": "storybook-tests", "argv": ["npm", "run", "test-storybook"], "timeoutMs": 600000, "cases": ["node", "scripts/test-case.mjs", "storybook"] },
    { "name": "storybook-build", "argv": ["npm", "run", "build-storybook"], "timeoutMs": 600000 },
    { "name": "build", "argv": ["npm", "run", "build"], "timeoutMs": 600000 },
    { "name": "station-verification", "argv": ["npm", "run", "verify"], "timeoutMs": 900000 }
  ],
  "skyport": { "style": "continents", "palette": 3, "ring": false, "moon": true }
}
```

## Commissioning

Done once, interactively with the Flight Director, before any mission that changes code:

1. Clone the repo. **Done.**
2. Turn on branch protection for `main`. **Done:** PRs required, admins included, no force pushes or deletions. The Crew gets no GitHub credential. Only the runner pushes, opens PRs and merges, so deny `gh` and `git push` in the Crew harness's permissions.
3. Add a CI workflow that runs the checks, plus a secret scan and a pre-push hook. **Done:** `.github/workflows/check.yml` (PR #10, merged), and `.git/hooks/pre-push` in the local clone runs gitleaks on every push, from any Dock.
4. Write `verify-caleb-mills-dev`. Prove it passes on `main` and fails on a deliberately broken change. **Done:** `npm run verify` (PR #10, merged) passed on `main` and failed on an injected `console.error`. The agent-facing recipes stay in the existing `verify-portfolio` skill.
5. Read `.cursor/`, which holds Cursor-format Station Modules, and decide whether to translate them or leave them alone. **Done:** `verify-portfolio` moved to `.agents/skills/` and runs on every OS (PR #11, merged). `.cursor/` is gone.
6. Mark this entry **Commissioned**. **Done.**
