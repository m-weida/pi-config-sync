# Contributing

Thanks for your interest in contributing to pi-config-sync!

## Setup

```bash
pnpm install
```

Requires Node.js >= 20 and the pnpm version pinned in `package.json` (`packageManager` field — Corepack will pick it up automatically).

## Before opening a PR

```bash
pnpm check   # build + tests
pnpm typecheck
```

- **`dist/` is committed** because Git-URL installs consume it directly. After changing `src/`, `bin/`, or `extensions/`, run `pnpm build` and commit the updated `dist/` — CI fails otherwise.
- **Keep it cross-platform.** The package runs on macOS, Linux, and Windows, and CI enforces this with a test matrix. Avoid platform-specific path handling; several historical bugs came from exactly that.
- Add or update tests for behavior changes.

## Reporting issues

Open a GitHub issue with your OS, Node version (`node --version`), and the output of `pi-sync doctor`.

**Never** paste contents of your private configuration repository, your `settings.json`, or anything that could contain credentials.
