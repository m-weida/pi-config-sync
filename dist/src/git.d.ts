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
/** Hash a file in the repo (used to compare a deleted file's preimage to the live copy). */
export declare function hashObject(targetDir: string, filePath: string): Promise<string>;
/** Push to remote. */
export declare function push(targetDir: string, remote: string | undefined, branch: string): Promise<void>;
/** Get status porcelained. */
export declare function status(targetDir: string): Promise<string>;
/** Create a branch and switch to it (uses `git switch -c`). */
export declare function switchNewBranch(targetDir: string, branch: string): Promise<void>;
/** Check if a merge is in progress (MERGE_HEAD exists). */
export declare function mergeInProgress(targetDir: string): Promise<boolean>;
/** Get list of unmerged paths (files with conflicts). */
export declare function unmergedPaths(targetDir: string): Promise<string[]>;
/** Return the remote URL. */
export declare function getRemoteUrl(targetDir: string): Promise<string | undefined>;
/** Add a remote (if not exists). */
export declare function addRemote(targetDir: string, name: string, url: string): Promise<void>;
/** Check if the repo has a commit. */
export declare function hasCommits(targetDir: string): Promise<boolean>;
//# sourceMappingURL=git.d.ts.map