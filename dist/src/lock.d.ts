/**
 * Acquire an exclusive lock on the sync directory using O_EXCL.
 * Returns a release function. If the lock is held by another process,
 * checks for stale locks (PID no longer running).
 */
export declare function acquireLock(lockFilePath: string): Promise<() => Promise<void>>;
//# sourceMappingURL=lock.d.ts.map