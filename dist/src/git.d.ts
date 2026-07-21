/**
 * Run a Git command with argv-only arguments, no shell, and GIT_TERMINAL_PROMPT=0.
 * Returns { stdout, stderr, exitCode }.
 */
export declare function git(args: string[], options?: {
    cwd?: string;
    env?: Record<string, string>;
    timeoutMs?: number;
}): Promise<{
    stdout: string;
    stderr: string;
    exitCode: number;
}>;
/** Clone a repository into `targetDir`. */
export declare function clone(repoUrl: string, targetDir: string, branch?: string): Promise<void>;
/** Initialize a new (bare-alternative) repository. We use a regular init for the sync repo. */
export declare function init(targetDir: string): Promise<void>;
/** Check if the working directory is a Git repository. */
export declare function check(targetDir: string): Promise<boolean>;
/** Returns true if the working tree is dirty (has uncommitted changes or untracked files). */
export declare function isDirty(targetDir: string): Promise<boolean>;
/** Commit staged changes. Returns the commit hash. */
export declare function commit(targetDir: string, message: string): Promise<string>;
/** Stage all changed files (including untracked). */
export declare function addAll(targetDir: string): Promise<void>;
/** Fetch from remote. */
export declare function fetch(targetDir: string, remote?: string, timeoutMs?: number): Promise<void>;
/**
 * Count commits the local HEAD is ahead/behind an upstream ref (e.g.
 * `origin/main`). Returns undefined when the ref does not exist or the
 * command fails (no remote, offline clone without the ref, etc.).
 */
export declare function aheadBehind(targetDir: string, upstreamRef: string): Promise<{
    ahead: number;
    behind: number;
} | undefined>;
/** Merge base branch (e.g., origin/main) into current branch. */
export declare function rebase(targetDir: string, branch: string): Promise<void>;
/** Push to remote. */
export declare function push(targetDir: string, remote: string | undefined, branch: string): Promise<void>;
/** Get status porcelained. */
export declare function status(targetDir: string): Promise<string>;
/** Get the current branch name. */
export declare function currentBranch(targetDir: string): Promise<string>;
/** Create a branch and switch to it (uses `git switch -c`). */
export declare function switchNewBranch(targetDir: string, branch: string): Promise<void>;
/** Check if a merge is in progress (MERGE_HEAD exists). */
export declare function mergeInProgress(targetDir: string): Promise<boolean>;
/** Get list of unmerged paths (files with conflicts). */
export declare function unmergedPaths(targetDir: string): Promise<string[]>;
/** Return the log of the last N commits (one-line format). */
export declare function log(targetDir: string, n?: number): Promise<string>;
/** Return the remote URL. */
export declare function getRemoteUrl(targetDir: string): Promise<string | undefined>;
/** Set the remote URL. */
export declare function setRemoteUrl(targetDir: string, url: string): Promise<void>;
/** Add a remote (if not exists). */
export declare function addRemote(targetDir: string, name: string, url: string): Promise<void>;
/** Check if the remote branch exists. */
export declare function remoteBranchExists(targetDir: string, branch: string): Promise<boolean>;
/** Show the diff of staged/unstaged changes. */
export declare function diff(targetDir: string): Promise<string>;
/** Show the diff between two branches/refs. */
export declare function diffRefs(targetDir: string, ref1: string, ref2: string): Promise<string>;
/** Hashes a file using git hash-object (returns SHA-1 as git uses). */
export declare function hashObject(targetDir: string, filePath: string): Promise<string>;
/** Read a file from the repo at a specific ref. */
export declare function show(targetDir: string, ref: string, filePath: string): Promise<string | null>;
/** Check if the repo has a commit. */
export declare function hasCommits(targetDir: string): Promise<boolean>;
/** Get the HEAD commit hash. */
export declare function headHash(targetDir: string): Promise<string | undefined>;
//# sourceMappingURL=git.d.ts.map