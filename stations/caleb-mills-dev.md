# caleb-mills-dev

The Flight Director's portfolio site. Next.js and TypeScript. Formerly `Portfolio-NextJS`.

| Field | Value |
|---|---|
| Remote | `https://github.com/Rakvadium/caleb-mills-dev` (public) |
| Base branch | `main` |
| Local path | `C:\Users\xenos\Programming\caleb-mills-dev` |
| Commissioned | **No** |

## Checks

Run each one separately, with a timeout, so the runner can tell which check failed.

| Check | Command |
|---|---|
| Type check | `npm run typecheck` |
| Lint | `npm run lint` |
| Unit tests | `npm test` |
| Storybook tests | `npm run test-storybook` |
| Storybook build | `npm run build-storybook` |
| Build | `npm run build` |
| Secret scan | Not set up yet |
| Station verification | `verify-caleb-mills-dev`, not written yet |

**Dock setup:** `npm ci`. The Storybook tests need Playwright browsers.

## Commissioning

Done once, interactively with the Flight Director, before any mission that changes code:

1. Clone the repo. **Done.**
2. Turn on branch protection for `main` (**done**: PRs required, admins included, no force pushes or deletions), and give the Crew a credential that can't merge.
3. Add a CI workflow that runs the checks, plus a secret scan and a pre-push hook.
4. Write `verify-caleb-mills-dev`. Prove it passes on `main` and fails on a deliberately broken change. `scripts/capture.mjs` and the existing Playwright dependency are the starting points.
5. Read `.cursor/`, which holds Cursor-format Station Modules, and decide whether to translate them or leave them alone.
6. Mark this entry **Commissioned**.
