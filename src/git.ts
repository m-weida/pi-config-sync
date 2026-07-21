import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/**
 * Run a Git command with argv-only arguments, no shell, and GIT_TERMINAL_PROMPT=0.
 * Returns { stdout, stderr, exitCode }.
 */
export async function git(
  args: string[],
  options?: { cwd?: string; env?: Record<string, string>; timeoutMs?: number },
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd: options?.cwd,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        ...options?.env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

    const timer: NodeJS.Timeout | undefined = options?.timeoutMs
      ? setTimeout(() => {
          child.kill('SIGTERM');
          // Hard kill after a grace period if SIGTERM didn't take.
          setTimeout(() => {
            if (!child.killed) child.kill('SIGKILL');
          }, 2000).unref();
        }, options.timeoutMs!).unref()
      : undefined;

    child.on('error', (err) => reject(err));

    child.on('close', (exitCode) => {
      if (timer) clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString('utf-8');
      const stderr = Buffer.concat(stderrChunks).toString('utf-8');
      resolve({ stdout, stderr, exitCode: exitCode ?? 1 });
    });
  });
}

/** Clone a repository into `targetDir`. */
export async function clone(repoUrl: string, targetDir: string, branch?: string): Promise<void> {
  const args = ['clone', repoUrl, targetDir];
  if (branch) args.push('--branch', branch, '--single-branch');
  const { stderr, exitCode } = await git(args);
  if (exitCode !== 0) throw new Error(`git clone failed: ${stderr}`);
}

/** Initialize a new (bare-alternative) repository. We use a regular init for the sync repo. */
export async function init(targetDir: string): Promise<void> {
  const { stderr, exitCode } = await git(['init', targetDir]);
  if (exitCode !== 0) throw new Error(`git init failed: ${stderr}`);
}

/** Check if the working directory is a Git repository. */
export async function check(targetDir: string): Promise<boolean> {
  const { exitCode } = await git(['rev-parse', '--git-dir'], { cwd: targetDir });
  return exitCode === 0;
}

/** Returns true if the working tree is dirty (has uncommitted changes or untracked files). */
export async function isDirty(targetDir: string): Promise<boolean> {
  const { stdout, exitCode } = await git(['status', '--porcelain'], { cwd: targetDir });
  if (exitCode !== 0) return true; // treat error as dirty
  return stdout.trim().length > 0;
}

/** Commit staged changes. Returns the commit hash. */
export async function commit(targetDir: string, message: string): Promise<string> {
  const { exitCode, stderr } = await git(['commit', '-m', message], { cwd: targetDir });
  if (exitCode !== 0) throw new Error(`git commit failed: ${stderr}`);
  const { stdout: hashOut } = await git(['rev-parse', 'HEAD'], { cwd: targetDir });
  return hashOut.trim();
}

/** Stage all changed files (including untracked). */
export async function addAll(targetDir: string): Promise<void> {
  const { exitCode, stderr } = await git(['add', '-A'], { cwd: targetDir });
  if (exitCode !== 0) throw new Error(`git add failed: ${stderr}`);
}

/** Fetch from remote. */
export async function fetch(targetDir: string, remote = 'origin', timeoutMs?: number): Promise<void> {
  const { exitCode, stderr } = await git(['fetch', remote], { cwd: targetDir, timeoutMs });
  if (exitCode !== 0) throw new Error(`git fetch failed: ${stderr}`);
}

/**
 * Count commits the local HEAD is ahead/behind an upstream ref (e.g.
 * `origin/main`). Returns undefined when the ref does not exist or the
 * command fails (no remote, offline clone without the ref, etc.).
 */
export async function aheadBehind(
  targetDir: string,
  upstreamRef: string,
): Promise<{ ahead: number; behind: number } | undefined> {
  const { stdout, exitCode } = await git(['rev-list', '--left-right', '--count', `HEAD...${upstreamRef}`], {
    cwd: targetDir,
  });
  if (exitCode !== 0) return undefined;
  const trimmed = stdout.trim();
  if (!trimmed) return undefined;
  const tokens = trimmed.split(/\s+/);
  if (tokens.length !== 2) return undefined;
  const [aheadStr, behindStr] = tokens;
  const ahead = Number(aheadStr);
  const behind = Number(behindStr);
  if (!Number.isFinite(ahead) || !Number.isFinite(behind)) return undefined;
  return { ahead, behind };
}

/** Merge base branch (e.g., origin/main) into current branch. */
export async function rebase(targetDir: string, branch: string): Promise<void> {
  // Use merge instead of rebase for safer conflict handling
  const { stdout, stderr, exitCode } = await git(['merge', '--no-edit', branch], { cwd: targetDir });
  if (exitCode !== 0) {
    const conflictMsg = `git merge conflict: ${stderr}\n${stdout}`;
    throw new Error(conflictMsg);
  }
}

/** Push to remote. */
export async function push(targetDir: string, remote = 'origin', branch: string): Promise<void> {
  const { exitCode, stderr } = await git(['push', remote, branch], { cwd: targetDir });
  if (exitCode !== 0) throw new Error(`git push failed: ${stderr}`);
}

/** Get status porcelained. */
export async function status(targetDir: string): Promise<string> {
  const { stdout, exitCode } = await git(['status', '--porcelain'], { cwd: targetDir });
  if (exitCode !== 0) return '';
  return stdout;
}

/** Get the current branch name. */
export async function currentBranch(targetDir: string): Promise<string> {
  const { stdout, exitCode } = await git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: targetDir });
  if (exitCode !== 0) throw new Error('Unable to determine current branch');
  return stdout.trim();
}

/** Create a branch and switch to it (uses `git switch -c`). */
export async function switchNewBranch(targetDir: string, branch: string): Promise<void> {
  const { exitCode, stderr } = await git(['switch', '-c', branch], { cwd: targetDir });
  if (exitCode !== 0) throw new Error(`git switch -c failed: ${stderr}`);
}

/** Check if a merge is in progress (MERGE_HEAD exists). */
export async function mergeInProgress(targetDir: string): Promise<boolean> {
  const { exitCode } = await git(['rev-parse', '--verify', 'MERGE_HEAD'], { cwd: targetDir });
  return exitCode === 0;
}

/** Get list of unmerged paths (files with conflicts). */
export async function unmergedPaths(targetDir: string): Promise<string[]> {
  const { stdout, exitCode } = await git(['diff', '--name-only', '--diff-filter=U'], { cwd: targetDir });
  if (exitCode !== 0) return [];
  return stdout.trim().split('\n').filter(Boolean);
}

/** Return the log of the last N commits (one-line format). */
export async function log(targetDir: string, n = 5): Promise<string> {
  const { stdout, exitCode } = await git(['log', `-${n}`, '--oneline'], { cwd: targetDir });
  if (exitCode !== 0) return '';
  return stdout;
}

/** Return the remote URL. */
export async function getRemoteUrl(targetDir: string): Promise<string | undefined> {
  const { stdout, exitCode } = await git(['remote', 'get-url', 'origin'], { cwd: targetDir });
  if (exitCode !== 0) return undefined;
  return stdout.trim();
}

/** Set the remote URL. */
export async function setRemoteUrl(targetDir: string, url: string): Promise<void> {
  const { exitCode, stderr } = await git(['remote', 'set-url', 'origin', url], { cwd: targetDir });
  if (exitCode !== 0) throw new Error(`git remote set-url failed: ${stderr}`);
}

/** Add a remote (if not exists). */
export async function addRemote(targetDir: string, name: string, url: string): Promise<void> {
  const { exitCode, stderr } = await git(['remote', 'add', name, url], { cwd: targetDir });
  if (exitCode !== 0 && exitCode !== 128) {
    // 128 = already exists, which is fine
    throw new Error(`git remote add failed: ${stderr}`);
  }
}

/** Check if the remote branch exists. */
export async function remoteBranchExists(targetDir: string, branch: string): Promise<boolean> {
  const { stdout, exitCode } = await git(['ls-remote', '--heads', 'origin', branch], { cwd: targetDir });
  if (exitCode !== 0) return false;
  return stdout.trim().length > 0;
}

/** Show the diff of staged/unstaged changes. */
export async function diff(targetDir: string): Promise<string> {
  const { stdout, exitCode } = await git(['diff', 'HEAD'], { cwd: targetDir });
  if (exitCode !== 0) return '';
  return stdout;
}

/** Show the diff between two branches/refs. */
export async function diffRefs(targetDir: string, ref1: string, ref2: string): Promise<string> {
  const { stdout, exitCode } = await git(['diff', ref1, ref2], { cwd: targetDir });
  if (exitCode !== 0) return '';
  return stdout;
}

/** Hashes a file using git hash-object (returns SHA-1 as git uses). */
export async function hashObject(targetDir: string, filePath: string): Promise<string> {
  const { stdout, exitCode, stderr } = await git(['hash-object', filePath], { cwd: targetDir });
  if (exitCode !== 0) throw new Error(`git hash-object failed: ${stderr}`);
  return stdout.trim();
}

/** Read a file from the repo at a specific ref. */
export async function show(targetDir: string, ref: string, filePath: string): Promise<string | null> {
  const { stdout, exitCode, stderr } = await git(['show', `${ref}:${filePath}`], { cwd: targetDir });
  if (exitCode !== 0) return null;
  return stdout;
}

/** Check if the repo has a commit. */
export async function hasCommits(targetDir: string): Promise<boolean> {
  const { exitCode } = await git(['rev-parse', 'HEAD'], { cwd: targetDir });
  return exitCode === 0;
}

/** Get the HEAD commit hash. */
export async function headHash(targetDir: string): Promise<string | undefined> {
  const { stdout, exitCode } = await git(['rev-parse', 'HEAD'], { cwd: targetDir });
  if (exitCode !== 0) return undefined;
  return stdout.trim();
}