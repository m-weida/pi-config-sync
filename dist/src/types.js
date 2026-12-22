// ── SyncConfig ──────────────────────────────────────────────────────────────
/** Current SyncConfig schema version. Bump when the config shape changes; migrations upgrade older configs. */
export const SYNC_CONFIG_VERSION = 1;
// ── Manifest (single source of truth for install identity) ───────────────────
/** Current manifest (pi-sync.json) schema version. Bump when the manifest shape changes. */
export const MANIFEST_SCHEMA_VERSION = 3;
// ── Constants ───────────────────────────────────────────────────────────────
/** File/directory names that are hard-excluded from sync. */
export const HARD_EXCLUDED = new Set([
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
export const PRIVATE_KEY_PATTERNS = [
    /^.*\.pem$/,
    /^.*\.key$/,
    /^id_rsa$/,
    /^id_ed25519$/,
    /^id_ecdsa$/,
    /^id_dsa$/,
];
/** Glob patterns for the root-level "managed defaults" (only when explicitly included). */
export const MANAGED_ROOT_FILES = [
    'AGENTS.md',
    'SYSTEM.md',
    'APPEND_SYSTEM.md',
    'settings.json',
    'keybindings.json',
];
/** Recursive directories that are always included when present. */
export const MANAGED_DIRS = [
    'extensions',
    'skills',
    'prompts',
    'themes',
    'agents',
];
/** Volatile keys inside settings.json that stay local and are never synced. */
export const IGNORED_SETTING_KEYS = new Set([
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
export const MUST_MATCH_SETTING_KEYS = new Set([
    'packages',
]);
/** Patterns that trigger a secret scan block. */
export const SECRET_PATTERNS = [
    // Private keys
    /-----BEGIN\s+(RSA\s+)?PRIVATE\s+KEY-----/i,
    // GitHub tokens
    /ghp_[a-zA-Z0-9]{36}/,
    /gho_[a-zA-Z0-9]{36}/,
    /ghu_[a-zA-Z0-9]{36}/,
    /ghs_[a-zA-Z0-9]{36}/,
    /ghr_[a-zA-Z0-9]{36}/,
    // OpenAI / Anthropic keys
    /sk-[a-zA-Z0-9]{32,}/,
    /sk-ant-[a-zA-Z0-9]{32,}/,
    // Suspicious JSON/property assignments (apiKey, token, password, secret).
    // A value that is only an environment variable reference ("$MY_KEY", "${KEY}") is not a secret.
    // "$KEY" without an underscore stays blocked: it could be a password like "$ecret123".
    /"(?:apiKey|api_key|apitoken|token|password|secret)"\s*:\s*"(?!\$(?:\w+_\w+|\{\w+\})")[^"]{4,}"/i,
    /(?:apiKey|api_key|apitoken|token|password|secret)\s*[=:]\s*['"](?!\$(?:\w+_\w+|\{\w+\})['"])[^'"]{4,}['"]/i,
    // Credential-bearing URLs (username:password@host)
    /https?:\/\/[^\s:@]+:[^\s:@]+@[^\s]+/i,
];
//# sourceMappingURL=types.js.map