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
/**
 * A quoted value that only refers to a secret stored elsewhere: "$MY_KEY", "${KEY}",
 * "${KEY:-}", "${env:KEY}", "${{ secrets.KEY }}" or "%MY_KEY%". Deliberately narrow:
 * "$ecret123", "%Summer2024%" or "${prod:abc}" could be literal passwords.
 */
const REFERENCE = String.raw `(?:\$\w{1,64}_\w{1,64}|\$\{\w+(?::-)?\}|\$\{(?:env|input|secret|secrets):\w[\w-]*\}|\$\{\{\s*(?:secrets|env|vars|inputs)\.\w+\s*\}\}|%\w{1,64}_\w{1,64}%)`;
/** Start of a key: not inside a word, but directly after an escaped "\n" in JSON or source code. */
const KEY_START = String.raw `(?:(?<![a-zA-Z0-9])|(?<=\\[nrt]))`;
/** Patterns that trigger a secret scan block. */
export const SECRET_PATTERNS = [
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
    new RegExp(String.raw `"(?:apiKey|api_key|apitoken|token|password|secret)"\s*:\s*"(?!${REFERENCE}")[^"]{4,}"`, 'i'),
    new RegExp(String.raw `(?:apiKey|api_key|apitoken|token|password|secret)\s*[=:]\s*['"](?!${REFERENCE}['"])[^'"]{4,}['"]`, 'i'),
    // Credential-bearing URLs (username:password@host)
    /https?:\/\/[^\s:@]+:[^\s:@]+@[^\s]+/i,
    // Environment variables with a literal value, as in { "env": { "MISTRAL_API_KEY": "..." } }.
    // Upper case only: names like "next_page_token" are usually not credentials.
    new RegExp(String.raw `"[A-Z][A-Z0-9_]*_(?:API_KEY|ACCESS_KEY|TOKEN|PASSWORD|SECRET)"\s*:\s*"(?!(?:${REFERENCE}|\$[A-Z0-9_]+)"|<)[^"\s]{8,}"`),
    // Provider keys that contain separators
    new RegExp(String.raw `${KEY_START}sk-(?:ant|proj|svcacct|admin|or)-[\w-]{32,}`),
    new RegExp(String.raw `${KEY_START}(?:AKIA|ASIA)[A-Z0-9]{16}(?![a-zA-Z0-9])`),
    /github_pat_\w{36,}/,
    /glpat-[\w-]{20,}/,
    /npm_[a-zA-Z0-9]{36}(?![a-zA-Z0-9])/,
    /hf_[a-zA-Z0-9]{34}(?![a-zA-Z0-9])/,
    /AIza[\w-]{35}/,
    /xox[abeoprs]-[a-zA-Z0-9-]{20,}/,
];
//# sourceMappingURL=types.js.map