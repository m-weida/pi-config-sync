import { spawn } from 'node:child_process';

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

/** Hash a file in the repo (used to compare a deleted file's preimage to the live copy). */
export async function hashObject(targetDir: string, filePath: string): Promise<string> {
  const { stdout, exitCode, stderr } = await git(['hash-object', filePath], { cwd: targetDir });
  if (exitCode !== 0) throw new Error(`git hash-object failed: ${stderr}`);
  return stdout.trim();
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

/** Return the remote URL. */
export async function getRemoteUrl(targetDir: string): Promise<string | undefined> {
  const { stdout, exitCode } = await git(['remote', 'get-url', 'origin'], { cwd: targetDir });
  if (exitCode !== 0) return undefined;
  return stdout.trim();
}

/** Add a remote (if not exists). */
export async function addRemote(targetDir: string, name: string, url: string): Promise<void> {
  const { exitCode, stderr } = await git(['remote', 'add', name, url], { cwd: targetDir });
  if (exitCode !== 0 && exitCode !== 128) {
    // 128 = already exists, which is fine
    throw new Error(`git remote add failed: ${stderr}`);
  }
}

/** Check if the repo has a commit. */
export async function hasCommits(targetDir: string): Promise<boolean> {
  const { exitCode } = await git(['rev-parse', 'HEAD'], { cwd: targetDir });
  return exitCode === 0;
}

