/** Node's process.platform type. */
export type Platform = NodeJS.Platform;

// ── SyncConfig ──────────────────────────────────────────────────────────────

/** Current SyncConfig schema version. Bump when the config shape changes; migrations upgrade older configs. */
export const SYNC_CONFIG_VERSION = 1 as const;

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

// ── Manifest (single source of truth for install identity) ───────────────────

/** Current manifest (pi-sync.json) schema version. Bump when the manifest shape changes. */
export const MANIFEST_SCHEMA_VERSION = 3 as const;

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

// ── SyncStatus ──────────────────────────────────────────────────────────────

export type SyncStatus =
  | 'idle'
  | 'syncing'
  | 'conflict'
  | 'dirty'
  | 'outofsync'
  | 'unconfigured';

// ── Result / Report types ───────────────────────────────────────────────────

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
  specs: { base: string; pnpm: string; pi: string };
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

// ── Internal types ──────────────────────────────────────────────────────────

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
export type ChangeClass =
  | 'identical'       // Local and repo match (both absent, both present with same hash, or both changed identically)
  | 'local_added'     // New locally; not in repo or baseline
  | 'local_modified'  // Local changed vs baseline; repo unchanged
  | 'local_deleted'   // Local deleted; repo unchanged from baseline
  | 'repo_added'      // New in repo; not local or baseline
  | 'repo_modified'   // Repo changed vs baseline; local unchanged
  | 'repo_deleted'    // Repo deleted; local unchanged from baseline
  | 'conflict';       // Both sides changed differently (including delete-vs-modify)

export interface ClassifiedChange {
  path: string;
  class: ChangeClass;
  localHash?: string;
  repoHash?: string;
  baselineHash?: string;
}

// ── Constants ───────────────────────────────────────────────────────────────

/** File/directory names that are hard-excluded from sync. */
export const HARD_EXCLUDED = new Set<string>([
  'auth.json',
  'trust.json',
  'sessions',
  'sessions.json',
  '.git',
  'node_modules',
  'bin',
  'cache',
  'logs',
  '.pi-sync',
  '.env',
  '.env.*',
  'git',
  'npm',
]);

/** Private-key filename patterns that are hard-excluded. */
export const PRIVATE_KEY_PATTERNS: RegExp[] = [
  /^.*\.pem$/i,
  /^.*\.key$/i,
  /^id_rsa$/i,
  /^id_ed25519$/i,
  /^id_ecdsa$/i,
  /^id_dsa$/i,
];

/** Glob patterns for the root-level "managed defaults" (only when explicitly included). */
export const MANAGED_ROOT_FILES = [
  'AGENTS.md',
  'SYSTEM.md',
  'APPEND_SYSTEM.md',
  'settings.json',
  'keybindings.json',
] as const;

/** Recursive directories that are always included when present. */
export const MANAGED_DIRS = [
  'extensions',
  'skills',
  'prompts',
  'themes',
  'agents',
] as const;

/** Volatile keys inside settings.json that stay local and are never synced. */
export const IGNORED_SETTING_KEYS = new Set<string>([
  'lastChangelogVersion',
  'trackingId',
  // Despite the name, `defaultModel` is the currently-selected model. It
  // changes frequently per device and only churns the private repo when
  // synced, so it stays local like other volatile UI state.
  'defaultModel',
]);

/** Default keys that are platform-specific in settings.json. */
export const DEFAULT_PLATFORM_SETTING_KEYS = [
  'shellPath',
  'externalEditor',
  'npmCommand',
  'sessionDir',
  'httpProxy',
];

/**
 * Keys that must be identical across all machines and are therefore never
 * split into per-platform settings. These represent shared install identity
 * (e.g. `packages`) rather than genuine platform config. Splitting them would
 * let each machine keep a divergent value forever — the root cause of the
 * historical `packages` drift between macOS and Windows.
 */
export const MUST_MATCH_SETTING_KEYS = new Set<string>([
  'packages',
]);

/**
 * A quoted value that only refers to a secret stored elsewhere: "$MY_KEY", "${KEY}",
 * "${KEY:-}", "${env:KEY}", "${{ secrets.KEY }}" or "%MY_KEY%". Deliberately narrow:
 * "$ecret123", "%Summer2024%" or "${prod:abc}" could be literal passwords.
 */
const REFERENCE = String.raw`(?:\$\w{1,64}_\w{1,64}|\$\{\w+(?::-)?\}|\$\{(?:env|input|secret|secrets):\w[\w-]*\}|\$\{\{\s*(?:secrets|env|vars|inputs)\.\w+\s*\}\}|%\w{1,64}_\w{1,64}%)`;

/** Start of a key: not inside a word, but directly after an escaped "\n" in JSON or source code. */
const KEY_START = String.raw`(?:(?<![a-zA-Z0-9])|(?<=\\[nrt]))`;

/** Patterns that trigger a secret scan block. */
export const SECRET_PATTERNS: RegExp[] = [
  // Private keys
  /-----BEGIN\s+(?:[A-Z0-9]+\s+){0,3}PRIVATE\s+KEY(?:\s+BLOCK)?-----/i,
  // GitHub tokens
  /ghp_[a-zA-Z0-9]{36}/,
  /gho_[a-zA-Z0-9]{36}/,
  /ghu_[a-zA-Z0-9]{36}/,
  /ghs_[a-zA-Z0-9]{36}/,
  /ghr_[a-zA-Z0-9]{36}/,
  // OpenAI / Anthropic keys
  /sk-[a-zA-Z0-9]{32,}/,
  /sk-ant-[a-zA-Z0-9]{32,}/,
  // Suspicious JSON/property assignments (apiKey, token, password, secret)
  new RegExp(String.raw`"(?:apiKey|api_key|apitoken|token|password|secret)"\s*:\s*"(?!${REFERENCE}")[^"]{4,}"`, 'i'),
  new RegExp(
    String.raw`(?:apiKey|api_key|apitoken|token|password|secret)\s*[=:]\s*['"](?!${REFERENCE}['"])[^'"]{4,}['"]`,
    'i',
  ),
  // Credential-bearing URLs (username:password@host)
  /https?:\/\/[^\s:@]+:[^\s:@]+@[^\s]+/i,
  // Environment variables with a literal value, as in { "env": { "MISTRAL_API_KEY": "..." } }.
  // Upper case only: names like "next_page_token" are usually not credentials.
  new RegExp(
    String.raw`"[A-Z][A-Z0-9_]*_(?:API_KEY|ACCESS_KEY|TOKEN|PASSWORD|SECRET)"\s*:\s*"(?!(?:${REFERENCE}|\$[A-Z0-9_]+)"|<)[^"\s]{8,}"`,
  ),
  // Provider keys that contain separators
  new RegExp(String.raw`${KEY_START}sk-(?:ant|proj|svcacct|admin|or)-[\w-]{32,}`),
  new RegExp(String.raw`${KEY_START}(?:AKIA|ASIA)[A-Z0-9]{16}(?![a-zA-Z0-9])`),
  /github_pat_\w{36,}/,
  /glpat-[\w-]{20,}/,
  /npm_[a-zA-Z0-9]{36}(?![a-zA-Z0-9])/,
  /hf_[a-zA-Z0-9]{34}(?![a-zA-Z0-9])/,
  /AIza[\w-]{35}/,
  /xox[abeoprs]-[a-zA-Z0-9-]{20,}/,
];
