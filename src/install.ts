/**
 * Install-identity introspection for `pi-sync doctor`.
 *
 * The "install identity" of a machine is the canonical Git URL it installed
 * `@m-weida/pi-config-sync` from, recorded in three places that can drift
 * independently:
 *
 *   1. `settings.json` `packages` (the value synced across machines)
 *   2. the global pnpm/npm install that provides the `pi-sync` CLI
 *   3. the pi extension install (`<agentDir>/git/<host>/<owner>/<repo>`)
 *
 * These helpers let `doctor` detect drift between the three without performing
 * any mutating operations. They are pure and injectable so they can be unit
 * tested without a real pnpm/pi install.
 */
import * as path from 'node:path';
import * as fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readJson, fileExists } from './files.js';

// ── Package-spec classification ─────────────────────────────────────────────

/**
 * A package spec is "local" if it points at a filesystem path rather than a
 * registry or Git remote. Local specs (`./..`, `link:`, `file:`, drive paths)
 * cause per-machine drift because they resolve to different trees on every
 * machine — exactly the deviation `doctor` exists to catch.
 */
export function isLocalPackageSpec(spec: string): boolean {
  const s = spec.trim();
  if (s === '') return true;
  if (s.startsWith('link:')) return true;
  if (s.startsWith('file:')) return true;
  if (s.startsWith('~')) return true;
  if (s.startsWith('./') || s.startsWith('../') || s === '.' || s === '..') return true;
  if (s.startsWith('/')) return true;
  // Windows drive path, e.g. C:\repo or C:/repo
  if (/^[A-Za-z]:[\\/]/.test(s)) return true;
  // No URL scheme but contains a backslash → likely a Windows relative path
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s) && s.includes('\\')) return true;
  return false;
}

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
export function canonicalRepoId(spec: string): string | undefined {
  let s = spec.trim();
  if (s === '') return undefined;
  // Strip pi's `git:` shorthand prefix (pi parses this itself).
  if (s.startsWith('git:')) s = s.slice(4);

  // ssh git@host:path
  const ssh = s.match(/^git@([^:]+):(.+)$/);
  if (ssh) return joinHostPath(stripUser(ssh[1]), stripDotGit(ssh[2]));

  // scheme://[user@]host/path
  const url = s.match(/^[a-z][a-z0-9+.-]*:\/\/([^/]+)\/(.+)$/i);
  if (url) return joinHostPath(stripUser(url[1]), stripDotGit(url[2]));

  // bare host/path (only when not a local path and host has no scheme colon)
  const bare = s.match(/^([^/\s:]+)\/(.+)$/);
  if (bare && !isLocalPackageSpec(s)) return joinHostPath(bare[1].toLowerCase(), stripDotGit(bare[2]));

  return undefined;
}

/** Drop a leading `user@` from a host component (e.g. `git@github.com` → `github.com`). */
function stripUser(host: string): string {
  const at = host.lastIndexOf('@');
  return (at >= 0 ? host.slice(at + 1) : host).toLowerCase();
}

function stripDotGit(p: string): string {
  return p.replace(/\.git$/i, '').replace(/\/+$/, '');
}

function joinHostPath(host: string, p: string): string {
  const clean = p.replace(/^\/+/, '');
  return clean ? `${host}/${clean}` : host;
}

// ── Installed package introspection ─────────────────────────────────────────

export interface InstalledPackage {
  name?: string;
  version?: string;
  repositoryUrl?: string;
}

/** Read name/version/repository from a package root's `package.json`. */
export async function readInstalledPackage(pkgRoot: string): Promise<InstalledPackage | undefined> {
  interface PkgJson {
    name?: string;
    version?: string;
    repository?: string | { url?: string };
  }
  const pkg = await readJson<PkgJson>(path.join(pkgRoot, 'package.json'));
  if (!pkg) return undefined;
  const repositoryUrl = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  return { name: pkg.name, version: pkg.version, repositoryUrl };
}

/**
 * Resolve the package root that contains the running module, by walking up
 * from the module's file URL until a `package.json` is found. Works for both
 * `dist/src/foo.js` (compiled) and `src/foo.ts` (tsx) layouts.
 */
export function resolveSelfPackageRoot(moduleFileUrl: string): string {
  let dir = path.dirname(fileURLToPath(moduleFileUrl));
  for (let i = 0; i < 10; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return dir;
}

/** Default self package root for the currently running module. */
export function defaultSelfPackageRoot(): string {
  return resolveSelfPackageRoot(import.meta.url);
}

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
export async function classifyInstallRoot(root: string): Promise<InstallClassification> {
  const hasGitDir = await fileExists(path.join(root, '.git'));
  const inStore = isUnderPnpmStore(root);
  let kind: InstallClassification['kind'] = 'unknown';
  if (inStore) kind = 'store';
  else if (hasGitDir) kind = 'local';
  return { kind, hasGitDir, inStore };
}

function isUnderPnpmStore(root: string): boolean {
  return root.split(path.sep).includes('store');
}

// ── pi extension install ────────────────────────────────────────────────────

/**
 * Derive the pi extension clone path for a package spec. pi clones Git packages
 * under `<agentDir>/git/<host>/<owner>/<repo>`. Returns `undefined` if the spec
 * is not a recognizable remote.
 */
export function piExtensionClonePath(agentDir: string, spec: string): string | undefined {
  const id = canonicalRepoId(spec);
  if (!id) return undefined;
  return path.join(agentDir, 'git', id);
}

/**
 * Determine whether a package root lies within pi's git-package clones
 * directory (`<agentDir>/git/...`). pi installs Git-based extension packages by
 * cloning them there, so a module running from that tree is a pi extension
 * invocation — not a stray local clone of the global CLI. This lets `doctor`
 * distinguish the expected extension-invocation provenance from genuine CLI
 * drift (a working clone used in place of `pnpm add --global`).
 */
export function isPiExtensionCloneRoot(agentDir: string, root: string): boolean {
  const clonesDir = path.join(agentDir, 'git');
  const rel = path.relative(clonesDir, root);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// ── Install command: URL normalization ──────────────────────────────────────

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
export function normalizeInstallSpecs(repoUrl: string): InstallSpecs {
  const base = repoUrl.trim().replace(/^git:/, '');
  return { base, pnpm: base, pi: `git:${base}` };
}

/**
 * Resolve the canonical install URL, preferring an explicit `--repo` override
 * and falling back to the running package's own `repository.url` (self-
 * describing source of truth). Returns `undefined` if neither is available.
 */
export async function resolveInstallUrl(
  override: string | undefined,
  selfPackageRoot: string | undefined,
): Promise<string | undefined> {
  if (override && override.trim()) return override.trim();
  const root = selfPackageRoot ?? defaultSelfPackageRoot();
  const pkg = await readInstalledPackage(root);
  return pkg?.repositoryUrl;
}

// ── Install command: subprocess ────────────────────────────────────────────

import type { InstallStepResult } from './types.js';

/**
 * Spawn a command cross-platform. Uses `shell: true` so Windows `.cmd` shims
 * (`pnpm.cmd`, `pi.cmd`) resolve. The arguments are passed as an array; the
 * shell joins them. No untrusted input is accepted into args.
 */
export function spawnCommand(
  cmd: string,
  args: string[],
  options?: { cwd?: string; timeout?: number },
): Promise<InstallStepResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: options?.cwd,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    const timer = options?.timeout
      ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGTERM');
        }, options.timeout)
      : undefined;
    child.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (timer) clearTimeout(timer);
      resolve({
        ran: false,
        notFound: err.code === 'ENOENT',
        exitCode: 1,
        stdout: '',
        stderr: err.message,
      });
    });
    child.on('close', (exitCode) => {
      if (timer) clearTimeout(timer);
      resolve({
        ran: true,
        notFound: false,
        exitCode: timedOut ? 124 : (exitCode ?? 1),
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
      });
    });
  });
}
