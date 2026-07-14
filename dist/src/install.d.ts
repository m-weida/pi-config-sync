/**
 * A package spec is "local" if it points at a filesystem path rather than a
 * registry or Git remote. Local specs (`./..`, `link:`, `file:`, drive paths)
 * cause per-machine drift because they resolve to different trees on every
 * machine — exactly the deviation `doctor` exists to catch.
 */
export declare function isLocalPackageSpec(spec: string): boolean;
/**
 * Canonical repo id for a Git/HTTPS/SSH remote spec: `host/owner/repo`,
 * lowercased host, no protocol, no trailing `.git`. Returns `undefined` if the
 * spec is not a recognizable remote (e.g. a local path or an `npm:` spec).
 *
 * Examples:
 *   git:https://github.com/m-weida/pi-config-sync.git → github.com/m-weida/pi-config-sync
 *   https://github.com/m-weida/pi-config-sync.git     → github.com/m-weida/pi-config-sync
 *   git@github.com:m-weida/pi-config-sync.git         → github.com/m-weida/pi-config-sync
 *   github.com/m-weida/pi-config-sync                 → github.com/m-weida/pi-config-sync
 */
export declare function canonicalRepoId(spec: string): string | undefined;
export interface InstalledPackage {
    name?: string;
    version?: string;
    repositoryUrl?: string;
}
/** Read name/version/repository from a package root's `package.json`. */
export declare function readInstalledPackage(pkgRoot: string): Promise<InstalledPackage | undefined>;
/**
 * Resolve the package root that contains the running module, by walking up
 * from the module's file URL until a `package.json` is found. Works for both
 * `dist/src/foo.js` (compiled) and `src/foo.ts` (tsx) layouts.
 */
export declare function resolveSelfPackageRoot(moduleFileUrl: string): string;
/** Default self package root for the currently running module. */
export declare function defaultSelfPackageRoot(): string;
export interface InstallClassification {
    /** 'local' = a working clone / `link:` target (has `.git`); 'store' = pnpm store path; 'unknown' = otherwise. */
    kind: 'store' | 'local' | 'unknown';
    /** The package root has a `.git` directory — the hallmark of a local clone or link. */
    hasGitDir: boolean;
    /** The path is inside a pnpm store (`.../store/vNN/...`). */
    inStore: boolean;
}
/**
 * Classify an install root. A properly installed package (from a Git URL via
 * `pnpm add --global`) lands in the pnpm store without a `.git` directory. A
 * local clone or `link:`/`pnpm link` target resolves to a working tree that
 * *does* contain `.git` — that is the drift signal.
 */
export declare function classifyInstallRoot(root: string): Promise<InstallClassification>;
/**
 * Derive the pi extension clone path for a package spec. pi clones Git packages
 * under `<agentDir>/git/<host>/<owner>/<repo>`. Returns `undefined` if the spec
 * is not a recognizable remote.
 */
export declare function piExtensionClonePath(agentDir: string, spec: string): string | undefined;
export interface InstallSpecs {
    /** The canonical base URL (no `git:` prefix), e.g. `https://github.com/m-weida/pi-config-sync.git`. */
    base: string;
    /** Form for `pnpm add --global` (plain URL; pnpm rejects the `git:` protocol prefix). */
    pnpm: string;
    /** Form for `pi install` and `settings.json packages` (pi's `git:` shorthand). */
    pi: string;
}
/**
 * Derive the per-tool URL forms from one source URL. This is the fix for
 * deviation #3: `pnpm add --global git:https://…` fails on macOS/Linux because
 * `git:` is pi's spec shorthand, not a valid git protocol. By deriving both
 * forms from one input, the two install commands can never drift on URL form.
 *
 * `git:https://host/path.git`  → pnpm `https://host/path.git`,  pi `git:https://host/path.git`
 * `https://host/path.git`      → pnpm `https://host/path.git`,  pi `git:https://host/path.git`
 * `git@host:path.git`          → pnpm `git@host:path.git`,       pi `git:git@host:path.git`
 * `ssh://git@host/path.git`    → pnpm `ssh://git@host/path.git`, pi `git:ssh://git@host/path.git`
 */
export declare function normalizeInstallSpecs(repoUrl: string): InstallSpecs;
/**
 * Resolve the canonical install URL, preferring an explicit `--repo` override
 * and falling back to the running package's own `repository.url` (self-
 * describing source of truth). Returns `undefined` if neither is available.
 */
export declare function resolveInstallUrl(override: string | undefined, selfPackageRoot: string | undefined): Promise<string | undefined>;
import type { InstallStepResult } from './types.js';
/**
 * Spawn a command cross-platform. Uses `shell: true` so Windows `.cmd` shims
 * (`pnpm.cmd`, `pi.cmd`) resolve. The arguments are passed as an array; the
 * shell joins them. No untrusted input is accepted into args.
 */
export declare function spawnCommand(cmd: string, args: string[], options?: {
    cwd?: string;
    timeout?: number;
}): Promise<InstallStepResult>;
//# sourceMappingURL=install.d.ts.map