/**
 * Self-update for the globally installed CLI.
 *
 * pi updates its extension at startup; the pnpm-global CLI has no such
 * mechanism, so it drifted stale once already (false conflict from a
 * pre-#12 `captureBaseline`). This module mimics pi's startup check,
 * lazily: no network in the hot path, worst-case staleness 1 day + 1 run.
 *
 * Flow per invocation:
 *  - cache says remoteVersion > installed → detached `pnpm add -g` now,
 *    current run finishes on old code, next run is new.
 *  - cache older than 24h → detached child re-fetches the remote
 *    package.json version and rewrites the cache (for the *next* run).
 *  - otherwise → nothing.
 */

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { readJson } from './files.js';
import { defaultSelfPackageRoot, readInstalledPackage } from './install.js';

// ponytail: hardcoded — this package always lives here; config would be theater.
const REPO_SPEC = 'github:m-weida/pi-config-sync';
const REMOTE_PKG_URL = 'https://raw.githubusercontent.com/m-weida/pi-config-sync/main/package.json';

export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** Min time between self-update attempts (also covers a crashed attempt's stale lock). */
export const LOCK_STALE_MS = 15 * 60 * 1000;

export interface UpdateCheckCache {
  checkedAt: string; // ISO timestamp of last remote check (or update attempt)
  remoteVersion?: string; // absent when the last fetch failed
}

export type UpdateAction = 'update' | 'recheck' | 'none';

/** True if `remote` is a strictly newer semver triple than `current`. Pre-release/build tags ignored. */
export function isNewerVersion(remote: string, current: string): boolean {
  const parse = (v: string): number[] =>
    v.split('.').map((p) => parseInt(p, 10) || 0);
  const r = parse(remote);
  const c = parse(current);
  for (let i = 0; i < 3; i++) {
    const diff = (r[i] ?? 0) - (c[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

/** Pure decision from cache state. Exported for testing. */
export function decideUpdateAction(
  nowMs: number,
  cache: UpdateCheckCache | undefined,
  currentVersion: string,
): UpdateAction {
  if (cache?.remoteVersion && isNewerVersion(cache.remoteVersion, currentVersion)) {
    return 'update';
  }
  const checkedAtMs = cache?.checkedAt ? Date.parse(cache.checkedAt) : NaN;
  if (!Number.isFinite(checkedAtMs) || nowMs - checkedAtMs > CHECK_INTERVAL_MS) {
    return 'recheck';
  }
  return 'none';
}

// Child-process script: fetch remote version, rewrite cache, exit. Runs fully
// detached so a slow network never delays CLI exit. Writes checkedAt even on
// failure so an offline machine doesn't retry every invocation.
const RECHECK_SCRIPT = `
const [cachePath, url] = process.argv.slice(1);
const fs = require('node:fs');
const write = (remoteVersion) =>
  fs.writeFileSync(cachePath, JSON.stringify({ checkedAt: new Date().toISOString(), remoteVersion }));
const ac = new AbortController();
setTimeout(() => ac.abort(), 5000).unref();
fetch(url, { signal: ac.signal })
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
  .then((p) => write(typeof p.version === 'string' ? p.version : undefined))
  .catch(() => write(undefined));
`;

function spawnDetached(cmd: string, args: string[]): void {
  // pnpm is a .cmd shim on Windows → needs shell there.
  const child = spawn(cmd, args, {
    detached: true,
    stdio: 'ignore',
    shell: process.platform === 'win32',
  });
  child.unref();
}

/**
 * Non-blocking startup self-update check. Never throws, never awaits network;
 * returns the action taken (for tests/logging). Disabled by `disabled`,
 * PI_SYNC_NO_UPDATE=1, or when running from a dev clone (`.git` present).
 */
export async function maybeSelfUpdate(options: {
  agentDir: string;
  disabled?: boolean;
}): Promise<UpdateAction> {
  try {
    if (options.disabled || process.env.PI_SYNC_NO_UPDATE) return 'none';

    const selfRoot = defaultSelfPackageRoot();
    if (fs.existsSync(path.join(selfRoot, '.git'))) return 'none'; // dev checkout / pnpm link
    const pkg = await readInstalledPackage(selfRoot);
    if (!pkg?.version) return 'none';

    const dir = path.join(options.agentDir, '.pi-sync');
    const cachePath = path.join(dir, 'update-check.json');
    const cache = await readJson<UpdateCheckCache>(cachePath);
    const action = decideUpdateAction(Date.now(), cache, pkg.version);
    if (action === 'none') return action;

    await fsp.mkdir(dir, { recursive: true });

    if (action === 'recheck') {
      // Optimistically throttle: if the child fails to write, we still retry at most daily.
      await fsp.writeFile(cachePath, JSON.stringify({ checkedAt: new Date().toISOString() }));
      spawnDetached(process.execPath, ['-e', RECHECK_SCRIPT, cachePath, REMOTE_PKG_URL]);
      return action;
    }

    // 'update': throttle attempts via a stale-tolerant lock file.
    const lockPath = path.join(dir, 'update.lock');
    try {
      const st = await fsp.stat(lockPath);
      if (Date.now() - st.mtimeMs < LOCK_STALE_MS) return action;
    } catch {
      // no lock yet
    }
    await fsp.writeFile(lockPath, String(process.pid));
    spawnDetached('pnpm', ['add', '-g', REPO_SPEC]);
    console.error(
      `pi-sync: CLI update available (${pkg.version} → ${cache?.remoteVersion}); updating in background, effective next run.`,
    );
    return action;
  } catch {
    return 'none'; // update checks must never break the actual command
  }
}
