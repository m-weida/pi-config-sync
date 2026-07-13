# Mac migration to Git install (one-time)

> **This file is temporary.** It exists only to migrate the Mac from its current
> local-clone install to the shared Git-URL install, so both machines use the
> *identical* setup. Delete this file (and its entry in the sync commit) as part
> of completing the steps below.

## Background

The package repository now ships the built `dist/`, so a Git-URL install
provides a working `pi-sync` CLI on every platform. This makes the macOS and
Windows setups identical (same two commands, same `packages` value, no
per-machine paths).

## Steps

1. Pull the latest sync so the repo is in the expected state:

   ```bash
   pi-sync sync
   ```

2. Replace the local-clone install with the Git-URL install (same as Windows):

   ```bash
   pnpm add --global git:https://github.com/m-weida/pi-config-sync.git
   pi install git:https://github.com/m-weida/pi-config-sync.git
   ```

   The private repository requires GitHub auth; Keychain handles this on macOS.

3. Verify the CLI and extension load:

   ```bash
   pi-sync status
   pi-sync doctor
   ```

4. Confirm `packages` in `~/.pi/agent/settings.json` is the shared Git URL:

   ```json
   "packages": [
     "git:https://github.com/m-weida/pi-config-sync.git"
   ]
   ```

   It should already be this value after step 1. If not, run `pi-sync sync`
   again — the shared `common/settings.json` now carries the Git URL.

5. Remove this file from the package repository (it is a normal Git file, not
   managed by pi-sync):

   ```bash
   cd /path/to/pi-config-sync   # your local clone of the package repo
   git rm MAC_SETUP.md
   git commit -m "Remove temporary Mac migration guide"
   git push origin main
   ```

## After completion

- Both machines use the same install commands and the same `packages` value.
- No platform-specific `packages` split remains.
- Run `pi-sync sync` before/after editing config on either machine.
