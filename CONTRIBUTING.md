# Contributing

Thanks for your interest in contributing to pi-config-sync!

## Setup

```bash
pnpm install
```

Requires Node.js >= 20 and the pnpm version pinned in `package.json` (`packageManager` field — Corepack will pick it up automatically).

## Before opening a PR

```bash
pnpm typecheck
pnpm test
```

- **`dist/` is committed** because Git-URL installs consume it directly. After changing `src/`, `bin/`, or `extensions/`, run `pnpm build` and commit the updated `dist/` — CI fails otherwise.
- **Keep it cross-platform.** The package runs on macOS, Linux, and Windows, and CI enforces this with a test matrix. Avoid platform-specific path handling; several historical bugs came from exactly that.
- Add or update tests for behavior changes.

## Releasing (automatic)

Version bumps are fully automatic — **do not edit `version` in `package.json` manually.**

Every push to `main` runs the Release workflow (`.github/workflows/release.yml`), which:

1. Computes the next version from the conventional-commit messages since the last `v*` tag (`scripts/version-bump.mjs`):
   - any commit with `BREAKING CHANGE` in the body or `!` before the colon (`feat!:`) → **major**
   - any commit starting with `feat` → **minor**
   - everything else → **patch** (safe default: the version on `main` can never go stale)
2. Commits the bump as `chore(release): X.Y.Z`, tags `vX.Y.Z`, pushes both.

Bumping happens on `main` *after* merge, serialized by a workflow concurrency group — never in PR branches — so parallel PRs cannot collide on the version field.

The version matters beyond cosmetics: pi's extension update check, the private repo manifest, `pi-sync doctor`, and the CLI self-update all detect drift by comparing it.

**One-time setup:** the ruleset protecting `main` requires PRs, which would reject the workflow's push. Add *GitHub Actions* to the ruleset's bypass actors (Settings → Rules → Rulesets → *main* → Bypass actors), or provide a PAT as a `RELEASE_TOKEN` secret and use it in the workflow's checkout step.

**Manual fallback:** if the automation is broken, bump `version` on a branch and merge — the workflow will simply add another (patch) bump on top. To verify the bump logic locally: `node scripts/version-bump.mjs --selfcheck`.

## Reporting issues

Open a GitHub issue with your OS, Node version (`node --version`), and the output of `pi-sync doctor`.

**Never** paste contents of your private configuration repository, your `settings.json`, or anything that could contain credentials.
