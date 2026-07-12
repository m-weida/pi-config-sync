import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { SECRET_PATTERNS, HARD_EXCLUDED, PRIVATE_KEY_PATTERNS } from './types.js';

// ── Path traversal check ────────────────────────────────────────────────────

/**
 * Assert that `target` resolves inside `base`. Throws if it escapes.
 */
export function assertInside(base: string, target: string): void {
  const rel = path.relative(base, path.resolve(target));
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path traversal detected: ${target} is outside ${base}`);
  }
}

// ── Safe walk ───────────────────────────────────────────────────────────────

export interface WalkEntry {
  /** Absolute path to the file. */
  absolutePath: string;
  /** Path relative to root. */
  relativePath: string;
}

/**
 * Walk a directory recursively, returning only regular files (no symlinks, no dirs).
 * Respects HARD_EXCLUDED names at any level.
 */
export async function walk(root: string): Promise<WalkEntry[]> {
  const results: WalkEntry[] = [];

  async function walkDir(dirPath: string): Promise<void> {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dirPath, { withFileTypes: true });
    } catch {
      return; // skip inaccessible
    }

    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      const relativePath = path.relative(root, fullPath);

      // Check if the entry name is hard-excluded
      if (HARD_EXCLUDED.has(entry.name) || HARD_EXCLUDED.has(`.${entry.name}`)) {
        continue;
      }

      // Check if the relative path matches any excluded pattern
      if (isExcluded(relativePath)) {
        continue;
      }

      if (entry.isDirectory()) {
        await walkDir(fullPath);
      } else if (entry.isFile() && !entry.isSymbolicLink()) {
        results.push({ absolutePath: fullPath, relativePath });
      }
      // Symlinks and non-files are skipped
    }
  }

  await walkDir(root);
  return results;
}

/** Check if a relative path matches any hard-excluded pattern (including glob-like). */
function isExcluded(relativePath: string): boolean {
  const parts = relativePath.split(path.sep);
  for (const part of parts) {
    if (HARD_EXCLUDED.has(part)) return true;
    // Glob-like patterns: .env.*
    for (const excluded of HARD_EXCLUDED) {
      if (excluded.includes('*')) {
        const pattern = excluded.replace(/\./g, '\\.').replace(/\*/g, '.*');
        if (new RegExp(`^${pattern}$`).test(part)) return true;
      }
    }
  }

  // Check .env.* at the start of filenames
  if (/^\.env\..+/.test(path.basename(relativePath))) return true;

  // Check private-key filename patterns
  const basename = path.basename(relativePath);
  for (const pattern of PRIVATE_KEY_PATTERNS) {
    if (pattern.test(basename)) return true;
  }

  return false;
}

// ── SHA-256 snapshots ───────────────────────────────────────────────────────

/**
 * Compute SHA-256 hash of a file.
 */
export async function sha256(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

/**
 * Create a snapshot of files in a directory, mapping relative paths to SHA-256 hashes.
 */
export async function snapshot(root: string, filePaths?: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const files = filePaths ?? (await walk(root));

  for (const entry of files) {
    const relPath = typeof entry === 'string' ? entry : entry.relativePath;
    const absPath = typeof entry === 'string' ? path.join(root, entry) : entry.absolutePath;
    try {
      const hash = await sha256(absPath);
      map.set(relPath, hash);
    } catch {
      // skip inaccessible files
    }
  }

  return map;
}

// ── Atomic writes ───────────────────────────────────────────────────────────

/**
 * Write a file atomically by writing to a sibling temp file and renaming.
 * This ensures that partial writes are never visible.
 */
export async function atomicWrite(filePath: string, content: string | Buffer): Promise<void> {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = filePath + '.tmp.' + process.pid + '.' + Date.now();
  await fsp.writeFile(tmpPath, content, { mode: 0o644 });
  await fsp.rename(tmpPath, filePath);
}

/**
 * Atomic JSON write.
 */
export async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const content = JSON.stringify(data, null, 2) + '\n';
  await atomicWrite(filePath, content);
}

// ── Secret scanner ──────────────────────────────────────────────────────────

export interface SecretScanResult {
  secretsFound: boolean;
  findings: { path: string; matchedPattern: string }[];
}

/**
 * Scan file content for secrets. Returns findings if any.
 */
export async function scanSecrets(filePath: string): Promise<SecretScanResult> {
  const findings: { path: string; matchedPattern: string }[] = [];
  try {
    const content = await fsp.readFile(filePath, 'utf-8');
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.test(content)) {
        findings.push({ path: filePath, matchedPattern: pattern.source });
      }
    }
  } catch {
    // skip unreadable files
  }
  return { secretsFound: findings.length > 0, findings };
}

/**
 * Scan multiple files for secrets. Returns results keyed by file path.
 */
export async function scanSecretsMulti(filePaths: string[]): Promise<Map<string, SecretScanResult>> {
  const results = new Map<string, SecretScanResult>();
  for (const fp of filePaths) {
    const result = await scanSecrets(fp);
    if (result.secretsFound) {
      results.set(fp, result);
    }
  }
  return results;
}

// ── MKDIR helper ────────────────────────────────────────────────────────────

/**
 * Ensure a directory exists, creating parents if needed.
 */
export async function ensureDir(dirPath: string): Promise<void> {
  await fsp.mkdir(dirPath, { recursive: true });
}

// ── File existence ──────────────────────────────────────────────────────────

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fsp.access(filePath, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

// ── Read JSON ───────────────────────────────────────────────────────────────

export async function readJson<T = unknown>(filePath: string): Promise<T | undefined> {
  try {
    const content = await fsp.readFile(filePath, 'utf-8');
    return JSON.parse(content) as T;
  } catch {
    return undefined;
  }
}

// ── Copy file (with atomic write) ───────────────────────────────────────────

export async function copyFileAtomic(src: string, dest: string): Promise<void> {
  const content = await fsp.readFile(src);
  await atomicWrite(dest, content);
}