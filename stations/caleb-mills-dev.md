# caleb-mills-dev

The Flight Director's portfolio site. Next.js and TypeScript. Formerly `Portfolio-NextJS`.

**Commissioned:** No.

The runner reads this block. Each check runs separately, with its own timeout, so a failure names the check that failed. The Storybook tests need Playwright browsers. The secret scan and `verify-caleb-mills-dev` are added during Commissioning.

```json
{
  "repository": "Rakvadium/caleb-mills-dev",
  "path": "C:\\Users\\xenos\\Programming\\caleb-mills-dev",
  "baseBranch": "main",
  "env": [],
  "setup": [
    { "name": "install", "argv": ["npm", "ci"], "timeoutMs": 600000 }
  ],
  "checks": [
    { "name": "typecheck", "argv": ["npm", "run", "typecheck"], "timeoutMs": 300000 },
    { "name": "lint", "argv": ["npm", "run", "lint"], "timeoutMs": 300000 },
    { "name": "unit-tests", "argv": ["npm", "test"], "timeoutMs": 300000 },
    { "name": "storybook-tests", "argv": ["npm", "run", "test-storybook"], "timeoutMs": 600000 },
    { "name": "storybook-build", "argv": ["npm", "run", "build-storybook"], "timeoutMs": 600000 },
    { "name": "build", "argv": ["npm", "run", "build"], "timeoutMs": 600000 }
  ]
}
```

## Commissioning

Done once, interactively with the Flight Director, before any mission that changes code:

1. Clone the repo. **Done.**
2. Turn on branch protection for `main`. **Done:** PRs required, admins included, no force pushes or deletions. The Crew gets no GitHub credential. Only the runner pushes, opens PRs and merges, so deny `gh` and `git push` in the Crew harness's permissions.
3. Add a CI workflow that runs the checks, plus a secret scan and a pre-push hook.
4. Write `verify-caleb-mills-dev`. Prove it passes on `main` and fails on a deliberately broken change. `scripts/capture.mjs` and the existing Playwright dependency are the starting points.
5. Read `.cursor/`, which holds Cursor-format Station Modules, and decide whether to translate them or leave them alone.
6. Mark this entry **Commissioned**.
