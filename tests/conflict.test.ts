import { describe, it, expect } from 'vitest';

/**
 * Test the baseline-based two-sided change classification algorithm.
 * This is a unit test of the logic in sync.ts's classifyChanges.
 */

type ChangeClass =
  | 'local_only'
  | 'repo_only'
  | 'identical'
  | 'local_changed'
  | 'repo_changed'
  | 'both_changed'
  | 'conflict';

interface ClassifiedChange {
  path: string;
  class: ChangeClass;
  localHash?: string;
  repoHash?: string;
  baselineHash?: string;
}

/**
 * Pure function replicating the classification logic from sync.ts classifyChanges.
 * Includes deletion classification rules:
 * - local deletion with unchanged repo → delete repo file (local_only)
 * - repo deletion with unchanged live → delete live after backup (repo_only)
 * - divergent deletion/change → conflict
 */
function classify(
  baselineHash: string | undefined,
  localHash: string | undefined,
  repoHash: string | undefined,
): ChangeClass {
  // First pass: basic classification
  if (localHash && !repoHash) {
    // File exists locally but not in repo
    // But if baseline says it existed and repo was same as baseline, this is repo deletion
    if (baselineHash && repoHash === undefined) {
      // repoHash is undefined, so repo doesn't have it
      // If baseline existed and local matches baseline → repo deletion (repo_only)
      // If local differs from baseline → conflict
      if (localHash === baselineHash) {
        return 'repo_only'; // repo deleted, live unchanged → delete live
      }
      return 'conflict'; // repo deleted, live changed → conflict
    }
    return 'local_only';
  }

  if (!localHash && repoHash) {
    // File exists in repo but not locally
    if (baselineHash && repoHash === baselineHash) {
      // Repo unchanged from baseline, local deleted → delete repo file
      return 'local_only';
    }
    if (baselineHash && repoHash !== baselineHash) {
      // Repo changed, local deleted → conflict
      return 'conflict';
    }
    return 'repo_only';
  }

  if (localHash && repoHash && localHash === repoHash) {
    return 'identical';
  }

  if (localHash && repoHash) {
    // Both exist, different hashes
    if (baselineHash) {
      if (localHash === baselineHash && repoHash !== baselineHash) {
        return 'repo_changed';
      }
      if (repoHash === baselineHash && localHash !== baselineHash) {
        return 'local_changed';
      }
      if (localHash !== baselineHash && repoHash !== baselineHash) {
        return 'conflict';
      }
      return 'both_changed';
    } else {
      // No baseline, use repo as source of truth
      return 'repo_changed';
    }
  }

  // Both missing
  if (baselineHash) {
    // Both deleted from baseline
    return 'identical';
  }
  return 'identical';
}

describe('baseline conflict classification', () => {
  it('classifies identical files', () => {
    expect(classify('abc', 'abc', 'abc')).toBe('identical');
  });

  it('classifies local-only files', () => {
    expect(classify(undefined, 'abc', undefined)).toBe('local_only');
  });

  it('classifies repo-only files', () => {
    expect(classify(undefined, undefined, 'abc')).toBe('repo_only');
  });

  it('classifies local_changed when repo matches baseline', () => {
    expect(classify('abc', 'def', 'abc')).toBe('local_changed');
  });

  it('classifies repo_changed when local matches baseline', () => {
    expect(classify('abc', 'abc', 'def')).toBe('repo_changed');
  });

  it('classifies conflict when both differ from baseline differently', () => {
    expect(classify('abc', 'def', 'ghi')).toBe('conflict');
  });

  it('classifies identical when both changed the same way from baseline', () => {
    expect(classify('abc', 'def', 'def')).toBe('identical');
  });

  it('classifies no-baseline as repo_changed', () => {
    expect(classify(undefined, 'abc', 'def')).toBe('repo_changed');
  });

  it('classifies missing both as identical', () => {
    expect(classify(undefined, undefined, undefined)).toBe('identical');
  });

  it('classifies no-baseline with same hash as identical', () => {
    expect(classify(undefined, 'abc', 'abc')).toBe('identical');
  });
});

describe('deletion classification', () => {
  it('local deletion with unchanged repo → delete repo file (local_only)', () => {
    // Baseline had hash 'abc', repo still has 'abc', local is deleted
    expect(classify('abc', undefined, 'abc')).toBe('local_only');
  });

  it('repo deletion with unchanged live → delete live (repo_only)', () => {
    // Baseline had hash 'abc', local still has 'abc', repo is deleted
    expect(classify('abc', 'abc', undefined)).toBe('repo_only');
  });

  it('local deletion with repo changed → conflict', () => {
    // Baseline had 'abc', repo changed to 'def', local deleted
    expect(classify('abc', undefined, 'def')).toBe('conflict');
  });

  it('repo deletion with local changed → conflict', () => {
    // Baseline had 'abc', local changed to 'def', repo deleted
    expect(classify('abc', 'def', undefined)).toBe('conflict');
  });

  it('both deleted from baseline → identical', () => {
    expect(classify('abc', undefined, undefined)).toBe('identical');
  });

  it('no baseline, local only → local_only', () => {
    expect(classify(undefined, 'abc', undefined)).toBe('local_only');
  });

  it('no baseline, repo only → repo_only', () => {
    expect(classify(undefined, undefined, 'abc')).toBe('repo_only');
  });
});

describe('multi-file conflict detection', () => {
  interface Scenario {
    path: string;
    baselineHash?: string;
    localHash?: string;
    repoHash?: string;
  }

  function classifyAll(files: Scenario[]): ClassifiedChange[] {
    return files.map((f) => ({
      path: f.path,
      class: classify(f.baselineHash, f.localHash, f.repoHash),
      localHash: f.localHash,
      repoHash: f.repoHash,
      baselineHash: f.baselineHash,
    }));
  }

  it('detects no conflicts when everything is identical', () => {
    const files: Scenario[] = [
      { path: 'settings.json', baselineHash: 'abc', localHash: 'abc', repoHash: 'abc' },
      { path: 'AGENTS.md', baselineHash: 'def', localHash: 'def', repoHash: 'def' },
    ];
    const result = classifyAll(files);
    expect(result.filter((c) => c.class === 'conflict')).toHaveLength(0);
    expect(result.filter((c) => c.class === 'identical')).toHaveLength(2);
  });

  it('detects a single conflict', () => {
    const files: Scenario[] = [
      { path: 'settings.json', baselineHash: 'abc', localHash: 'xyz', repoHash: 'def' },
      { path: 'AGENTS.md', baselineHash: 'def', localHash: 'def', repoHash: 'ghi' },
    ];
    const result = classifyAll(files);
    const conflicts = result.filter((c) => c.class === 'conflict');
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].path).toBe('settings.json');
  });

  it('detects mixed local-only, repo-only, and conflicts', () => {
    const files: Scenario[] = [
      { path: 'local.txt', localHash: 'abc' },
      { path: 'repo.txt', repoHash: 'def' },
      { path: 'conflict.txt', baselineHash: 'old', localHash: 'new1', repoHash: 'new2' },
      { path: 'same.txt', baselineHash: 'old', localHash: 'new', repoHash: 'new' },
    ];
    const result = classifyAll(files);
    expect(result.find((c) => c.path === 'local.txt')?.class).toBe('local_only');
    expect(result.find((c) => c.path === 'repo.txt')?.class).toBe('repo_only');
    expect(result.find((c) => c.path === 'conflict.txt')?.class).toBe('conflict');
    expect(result.find((c) => c.path === 'same.txt')?.class).toBe('identical');
  });

  it('detects deletion scenarios: local deletion with unchanged repo', () => {
    const files: Scenario[] = [
      { path: 'deleted.txt', baselineHash: 'abc', localHash: undefined, repoHash: 'abc' },
    ];
    const result = classifyAll(files);
    expect(result[0].class).toBe('local_only');
  });

  it('detects deletion scenarios: repo deletion with unchanged live', () => {
    const files: Scenario[] = [
      { path: 'deleted.txt', baselineHash: 'abc', localHash: 'abc', repoHash: undefined },
    ];
    const result = classifyAll(files);
    expect(result[0].class).toBe('repo_only');
  });

  it('detects deletion scenarios: divergent deletion conflict', () => {
    const files: Scenario[] = [
      { path: 'conflict.txt', baselineHash: 'abc', localHash: undefined, repoHash: 'def' },
      { path: 'conflict2.txt', baselineHash: 'abc', localHash: 'def', repoHash: undefined },
    ];
    const result = classifyAll(files);
    expect(result.filter((c) => c.class === 'conflict')).toHaveLength(2);
  });
});