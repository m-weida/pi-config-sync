import type { SyncResult, DiffReport, DoctorReport, SetupResult, StatusReport, InstallResult, InstallStepResult } from './types.js';
export interface SyncOptions {
    repoUrl?: string;
    device?: string;
    branch?: string;
    agentDir: string;
    includes?: string[];
    platformSettingKeys?: string[];
    /** Override the running package root used by `doctor` install checks (tests). */
    selfPackageRoot?: string;
    /** Override for `pi-sync install`: the source Git URL (defaults to the package's own repository.url). */
    installRepoUrl?: string;
    /** Skip the `pnpm add --global` step in `pi-sync install`. */
    skipPnpm?: boolean;
    /** Skip the `pi install` step in `pi-sync install`. */
    skipPi?: boolean;
    /** Injectable subprocess runner for `pi-sync install` (tests). */
    spawnFn?: (cmd: string, args: string[]) => Promise<InstallStepResult>;
}
export declare function resolveAgentDir(agentDir?: string): string;
export declare function repoPath(options: {
    agentDir: string;
}): string;
/**
 * Install/repair the package from the canonical Git URL.
 *
 * Derives the correct per-tool URL form from a single source (an explicit
 * `--repo` override or the package's own `repository.url`), then runs the two
 * install commands that previously had to be hand-matched:
 *
 *   1. `pnpm add --global <https-url>`  — installs/updates the `pi-sync` CLI
 *   2. `pi install git:<https-url>`     — installs/updates the pi extension
 *
 * This is the fix for the recurring deviation where the documented
 * `pnpm add --global git:https://…` fails on macOS/Linux (pnpm rejects the
 * `git:` protocol prefix that is pi's spec shorthand). After both steps, the
 * P0 install-identity `doctor` checks are run; a non-healthy result fails.
 *
 * `spawnFn` is injectable for testing.
 */
export declare function install(options: SyncOptions): Promise<InstallResult>;
export declare function setup(options: SyncOptions): Promise<SetupResult>;
export declare function status(options: SyncOptions): Promise<StatusReport>;
export declare function diff(options: SyncOptions): Promise<DiffReport[]>;
export declare function sync(options: SyncOptions): Promise<SyncResult>;
export declare function continueSync(options: SyncOptions): Promise<SyncResult>;
export declare function doctor(options: SyncOptions): Promise<DoctorReport>;
/**
 * Apply repo state to live directory (used by `apply` command).
 */
export declare function apply(options: SyncOptions): Promise<SyncResult>;
//# sourceMappingURL=sync.d.ts.map