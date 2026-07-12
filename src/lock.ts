import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { fileExists } from './files.js';

// ── Lock file path ──────────────────────────────────────────────────────────

/**
 * Acquire an exclusive lock on the sync directory using O_EXCL.
 * Returns a release function. If the lock is held by another process,
 * checks for stale locks (PID no longer running).
 */
export async function acquireLock(lockFilePath: string): Promise<() => Promise<void>> {
  // Try to create the lock file exclusively
  const pid = process.pid.toString();

  try {
    // Use O_CREAT | O_EXCL | O_WRONLY via open
    const fd = await fsp.open(lockFilePath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o644);
    await fd.writeFile(pid, 'utf-8');
    await fd.close();
  } catch (err: unknown) {
    const nodeErr = err as NodeJS.ErrnoException;
    if (nodeErr.code === 'EEXIST') {
      // Lock exists – check if stale
      const stale = await isStaleLock(lockFilePath);
      if (stale) {
        await fsp.unlink(lockFilePath);
        // Retry
        return acquireLock(lockFilePath);
      }
      throw new Error(`Sync is already running (lock held by PID ${await readLockPid(lockFilePath)})`);
    }
    throw err;
  }

  // Return release function
  return async () => {
    try {
      await fsp.unlink(lockFilePath);
    } catch {
      // ignore if already removed
    }
  };
}

async function readLockPid(lockFilePath: string): Promise<string> {
  try {
    const content = await fsp.readFile(lockFilePath, 'utf-8');
    return content.trim();
  } catch {
    return 'unknown';
  }
}

async function isStaleLock(lockFilePath: string): Promise<boolean> {
  try {
    const pidStr = await readLockPid(lockFilePath);
    const pid = parseInt(pidStr, 10);
    if (isNaN(pid)) return true; // invalid PID → stale

    // Check if process exists (signal 0)
    try {
      process.kill(pid, 0);
      return false; // process is alive
    } catch {
      return true; // process not found → stale
    }
  } catch {
    return true; // can't read → stale
  }
}