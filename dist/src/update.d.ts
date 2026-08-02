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
export declare const CHECK_INTERVAL_MS: number;
/** Min time between self-update attempts (also covers a crashed attempt's stale lock). */
export declare const LOCK_STALE_MS: number;
export interface UpdateCheckCache {
    checkedAt: string;
    remoteVersion?: string;
}
export type UpdateAction = 'update' | 'recheck' | 'none';
/** True if `remote` is a strictly newer semver triple than `current`. Pre-release/build tags ignored. */
export declare function isNewerVersion(remote: string, current: string): boolean;
/** Pure decision from cache state. Exported for testing. */
export declare function decideUpdateAction(nowMs: number, cache: UpdateCheckCache | undefined, currentVersion: string): UpdateAction;
/**
 * Non-blocking startup self-update check. Never throws, never awaits network;
 * returns the action taken (for tests/logging). Disabled by `disabled`,
 * PI_SYNC_NO_UPDATE=1, or when running from a dev clone (`.git` present).
 */
export declare function maybeSelfUpdate(options: {
    agentDir: string;
    disabled?: boolean;
}): Promise<UpdateAction>;
//# sourceMappingURL=update.d.ts.map