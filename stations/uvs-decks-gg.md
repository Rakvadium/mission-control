# uvs-decks-gg

One line on what this Station is.

**Commissioned:** Yes, on 2026-12-09.

The runner reads this block.

```json
{
  "repository": "Rakvadium/uvs-decks-gg",
  "path": "C:\\Users\\xenos\\Programming\\uvs-decks-gg",
  "baseBranch": "dev",
  "env": ["CHROME", "CHROME_PATH", "UVS_VERIFY_CHROME"],
  "testPaths": ["tests/**", "**/*.test.ts", "**/*.test.tsx"],
  "setup": [
    { "name": "install", "argv": ["bun", "install", "--frozen-lockfile"], "timeoutMs": 600000 }
  ],
  "checks": [
    { "name": "secret-scan", "argv": ["gitleaks", "git", "--no-banner", "--redact", "--log-opts=origin/dev..HEAD", "."], "timeoutMs": 120000 },
    { "name": "typecheck", "argv": ["bun", "run", "typecheck"], "timeoutMs": 300000 },
    { "name": "lint", "argv": ["bun", "run", "lint"], "timeoutMs": 300000 },
    { "name": "unit-tests", "argv": ["bun", "test"], "timeoutMs": 300000, "cases": ["bun", "scripts/test-case.ts"] },
    { "name": "build", "argv": ["bun", "run", "build"], "timeoutMs": 600000 }
  ],
  "skyport": { "style": "swirl", "palette": 5, "ring": false, "moon": false }
}
```

## Commissioning

1. 
