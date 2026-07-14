import type { SyncResult, DiffReport, DoctorReport, SetupResult, StatusReport } from './types.js';
export interface SyncOptions {
    repoUrl?: string;
    device?: string;
    branch?: string;
    agentDir: string;
    includes?: string[];
    platformSettingKeys?: string[];
    /** Override the running package root used by `doctor` install checks (tests). */
    selfPackageRoot?: string;
}
export declare function resolveAgentDir(agentDir?: string): string;
export declare function repoPath(options: {
    agentDir: string;
}): string;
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