/**
 * Assert that `target` resolves inside `base`. Throws if it escapes.
 */
export declare function assertInside(base: string, target: string): void;
export interface WalkEntry {
    /** Absolute path to the file. */
    absolutePath: string;
    /** Path relative to root. */
    relativePath: string;
}
/**
 * Walk a directory recursively, returning only regular files (no symlinks, no dirs).
 * Respects HARD_EXCLUDED names at any level, unless `includeExcluded` is set.
 */
export declare function walk(root: string, options?: {
    includeExcluded?: boolean;
}): Promise<WalkEntry[]>;
/**
 * Check if an include refers to something hard-excluded, by name or through a
 * link or a different spelling. For setup only: links depend on the device, so
 * the sync itself must decide by name, which is the same on every side.
 */
export declare function refersToExcluded(baseDir: string, relativePath: string): boolean;
/** Check if a relative path matches any hard-excluded pattern (including glob-like). */
export declare function isExcluded(relativePath: string): boolean;
/**
 * Compute SHA-256 hash of a file.
 */
export declare function sha256(filePath: string): Promise<string>;
/**
 * Create a snapshot of files in a directory, mapping relative paths to SHA-256 hashes.
 */
export declare function snapshot(root: string, filePaths?: string[]): Promise<Map<string, string>>;
/**
 * Write a file atomically by writing to a sibling temp file and renaming.
 * This ensures that partial writes are never visible.
 */
export declare function atomicWrite(filePath: string, content: string | Buffer): Promise<void>;
/**
 * Atomic JSON write.
 */
export declare function atomicWriteJson(filePath: string, data: unknown): Promise<void>;
export interface SecretScanResult {
    secretsFound: boolean;
    findings: {
        path: string;
        matchedPattern: string;
    }[];
}
/**
 * Scan file content for secrets. Returns findings if any.
 */
export declare function scanSecrets(filePath: string): Promise<SecretScanResult>;
/**
 * Scan multiple files for secrets. Returns results keyed by file path.
 */
export declare function scanSecretsMulti(filePaths: string[]): Promise<Map<string, SecretScanResult>>;
/**
 * Ensure a directory exists, creating parents if needed.
 */
export declare function ensureDir(dirPath: string): Promise<void>;
export declare function fileExists(filePath: string): Promise<boolean>;
export declare function readJson<T = unknown>(filePath: string): Promise<T | undefined>;
export declare function copyFileAtomic(src: string, dest: string): Promise<void>;
//# sourceMappingURL=files.d.ts.map