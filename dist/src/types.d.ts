export type Platform = 'aix' | 'android' | 'darwin' | 'freebsd' | 'haiku' | 'linux' | 'openbsd' | 'sunos' | 'win32' | 'cygwin' | 'netbsd';
/** Current SyncConfig schema version. Bump when the config shape changes; migrations upgrade older configs. */
export declare const SYNC_CONFIG_VERSION: 1;
/** The persisted configuration for a sync session. */
export interface SyncConfig {
    /** Schema version. */
    version: typeof SYNC_CONFIG_VERSION;
    /** Remote Git repository URL. */
    repoUrl: string;
    /** Branch to sync against. */
    branch: string;
    /** Human-readable device name. */
    device: string;
    /** The node process.platform at setup time. */
    platform: Platform;
    /** Glob patterns for additional files/dirs to include. */
    includes: string[];
    /** Keys inside settings.json that are platform-specific. */
    platformSettingKeys: string[];
}
/** Current manifest (pi-sync.json) schema version. Bump when the manifest shape changes. */
export declare const MANIFEST_SCHEMA_VERSION: 3;
/**
 * The repo manifest, synced to all machines. Carries the canonical install
 * identity (Git URL + package version) so a new machine knows exactly what to
 * install without reading README prose, and `doctor` can detect cross-machine
 * drift. The last-syncing machine records its install identity; other machines
 * compare against it.
 */
export interface Manifest {
    /** Manifest schema version. */
    schemaVersion: typeof MANIFEST_SCHEMA_VERSION;
    /** Human-readable device name that last wrote the manifest. */
    device: string;
    /** The node process.platform at last write. */
    platform: Platform;
    /** ISO timestamp of initial manifest creation. */
    createdAt: string;
    /** Canonical Git URL the pi-config-sync package was installed from. */
    installUrl?: string;
    /** Package version of the pi-config-sync install that wrote this manifest. */
    installVersion?: string;
}
export type SyncStatus = 'idle' | 'syncing' | 'conflict' | 'dirty' | 'outofsync' | 'unconfigured';
export interface SyncResult {
    success: boolean;
    status: SyncStatus;
    changes: ChangeReport[];
    errors: string[];
    warnings: string[];
}
export interface ChangeReport {
    /** Relative path within the agent directory. */
    path: string;
    /** What happened to this entry. */
    action: 'added' | 'modified' | 'removed' | 'conflict' | 'skipped' | 'unchanged';
    /** Whether this came from the common pool or a platform file. */
    source?: 'common' | 'platform' | 'local' | 'baseline' | 'repo';
}
export interface DiffReport {
    path: string;
    localHash?: string;
    repoHash?: string;
    baselineHash?: string;
    /** The operation that will happen on sync. */
    change: 'add' | 'modify' | 'remove' | 'conflict';
    /** Which side owns the change. */
    direction: 'local→repo' | 'repo→local' | 'both';
}
export interface DoctorReport {
    /** True when there are no error-level checks. Warnings do not clear this. */
    healthy: boolean;
    /** Error-level problems (blocking drift). */
    issues: string[];
    /** Advisory problems (non-blocking). */
    warnings: string[];
    checks: Record<string, 'ok' | 'warn' | 'error'>;
}
export interface SetupResult {
    success: boolean;
    initialized: boolean;
    config: SyncConfig;
    errors: string[];
}
/** Outcome of a single subprocess in `pi-sync install`. */
export interface InstallStepResult {
    ran: boolean;
    notFound: boolean;
    exitCode: number;
    stdout: string;
    stderr: string;
}
/** Outcome of `pi-sync install` (global pnpm install + pi extension install + doctor). */
export interface InstallResult {
    success: boolean;
    /** The resolved source URL (no `git:` prefix). */
    repoUrl: string;
    /** The per-tool spec forms derived from `repoUrl`. */
    specs: {
        base: string;
        pnpm: string;
        pi: string;
    };
    pnpm: InstallStepResult;
    pi: InstallStepResult;
    doctor: DoctorReport;
    errors: string[];
    warnings: string[];
}
export interface StatusReport {
    configured: boolean;
    config?: SyncConfig;
    status: SyncStatus;
    localChanges: number;
    repoChanges: number;
    conflictCount: number;
    lastSync?: string;
    /** Commits the local repo is ahead of origin/<branch> (unpushed). */
    ahead?: number;
    /** Commits the local repo is behind origin/<branch> (remote has newer config). */
    behind?: number;
}
export interface BaselineEntry {
    path: string;
    hash: string;
}
export interface Baseline {
    files: BaselineEntry[];
    timestamp: string;
}
/**
 * Non-lossy change classification based on the (baseline, local, repo) tuple.
 * Each class has exactly one meaning; direction and operation are derivable.
 */
export type ChangeClass = 'identical' | 'local_added' | 'local_modified' | 'local_deleted' | 'repo_added' | 'repo_modified' | 'repo_deleted' | 'conflict';
export interface ClassifiedChange {
    path: string;
    class: ChangeClass;
    localHash?: string;
    repoHash?: string;
    baselineHash?: string;
}
/** File/directory names that are hard-excluded from sync. */
export declare const HARD_EXCLUDED: Set<string>;
/** Private-key filename patterns that are hard-excluded. */
export declare const PRIVATE_KEY_PATTERNS: RegExp[];
/** Glob patterns for the root-level "managed defaults" (only when explicitly included). */
export declare const MANAGED_ROOT_FILES: readonly ['AGENTS.md', 'SYSTEM.md', 'APPEND_SYSTEM.md', 'settings.json', 'keybindings.json'];
/** Recursive directories that are always included when present. */
export declare const MANAGED_DIRS: readonly ['extensions', 'skills', 'prompts', 'themes', 'agents'];
/** Volatile keys inside settings.json that stay local and are never synced. */
export declare const IGNORED_SETTING_KEYS: Set<string>;
/** Default keys that are platform-specific in settings.json. */
export declare const DEFAULT_PLATFORM_SETTING_KEYS: string[];
/**
 * Keys that must be identical across all machines and are therefore never
 * split into per-platform settings. These represent shared install identity
 * (e.g. `packages`) rather than genuine platform config. Splitting them would
 * let each machine keep a divergent value forever — the root cause of the
 * historical `packages` drift between macOS and Windows.
 */
export declare const MUST_MATCH_SETTING_KEYS: Set<string>;
/** Patterns that trigger a secret scan block. */
export declare const SECRET_PATTERNS: RegExp[];
//# sourceMappingURL=types.d.ts.map