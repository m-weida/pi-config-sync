import { describe, it, expect } from 'vitest';
import { classifyChange, type ChangeClass } from '../src/sync.js';

/**
 * Test the pure classification function used by classifyChanges.
 * The test imports the real implementation — no hand-rolled replica.
 */

describe('baseline conflict classification', () => {
  it('classifies identical files', () => {
    expect(classifyChange('abc', 'abc', 'abc')).toBe('identical');
  });

  it('classifies local-added files (no baseline)', () => {
    expect(classifyChange(undefined, 'abc', undefined)).toBe('local_added');
  });

  it('classifies repo-added files (no baseline)', () => {
    expect(classifyChange(undefined, undefined, 'abc')).toBe('repo_added');
  });

  it('classifies local_modified when repo matches baseline', () => {
    expect(classifyChange('abc', 'def', 'abc')).toBe('local_modified');
  });

  it('classifies repo_modified when local matches baseline', () => {
    expect(classifyChange('abc', 'abc', 'def')).toBe('repo_modified');
  });

  it('classifies conflict when both differ from baseline differently', () => {
    expect(classifyChange('abc', 'def', 'ghi')).toBe('conflict');
  });

  it('classifies identical when both changed the same way from baseline', () => {
    expect(classifyChange('abc', 'def', 'def')).toBe('identical');
  });

  it('classifies conflict when no baseline and both differ', () => {
    expect(classifyChange(undefined, 'abc', 'def')).toBe('conflict');
  });

  it('classifies both absent as identical', () => {
    expect(classifyChange(undefined, undefined, undefined)).toBe('identical');
  });

  it('classifies no-baseline with same hash as identical', () => {
    expect(classifyChange(undefined, 'abc', 'abc')).toBe('identical');
  });
});

describe('deletion classification', () => {
  it('local deletion with unchanged repo → local_deleted', () => {
    // Baseline had hash 'abc', repo still has 'abc', local is deleted
    expect(classifyChange('abc', undefined, 'abc')).toBe('local_deleted');
  });

  it('repo deletion with unchanged live → repo_deleted', () => {
    // Baseline had hash 'abc', local still has 'abc', repo is deleted
    expect(classifyChange('abc', 'abc', undefined)).toBe('repo_deleted');
  });

  it('local deletion with repo changed → conflict', () => {
    // Baseline had 'abc', repo changed to 'def', local deleted
    expect(classifyChange('abc', undefined, 'def')).toBe('conflict');
  });

  it('repo deletion with local changed → conflict', () => {
    // Baseline had 'abc', local changed to 'def', repo deleted
    expect(classifyChange('abc', 'def', undefined)).toBe('conflict');
  });

  it('both deleted from baseline → identical', () => {
    expect(classifyChange('abc', undefined, undefined)).toBe('identical');
  });

  it('no baseline, local only → local_added', () => {
    expect(classifyChange(undefined, 'abc', undefined)).toBe('local_added');
  });

  it('no baseline, repo only → repo_added', () => {
    expect(classifyChange(undefined, undefined, 'abc')).toBe('repo_added');
  });
});

describe('multi-file conflict detection', () => {
  interface Scenario {
    path: string;
    baselineHash?: string;
    localHash?: string;
    repoHash?: string;
  }

  function classifyAll(files: Scenario[]): { path: string; class: ChangeClass; localHash?: string; repoHash?: string; baselineHash?: string }[] {
    return files.map((f) => ({
      path: f.path,
      class: classifyChange(f.baselineHash, f.localHash, f.repoHash),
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
    expect(result.filter((c) => c.class === 'repo_modified')).toHaveLength(1);
  });

  it('detects mixed local-added, repo-added, and conflicts', () => {
    const files: Scenario[] = [
      { path: 'local.txt', localHash: 'abc' },
      { path: 'repo.txt', repoHash: 'def' },
      { path: 'conflict.txt', baselineHash: 'old', localHash: 'new1', repoHash: 'new2' },
      { path: 'same.txt', baselineHash: 'old', localHash: 'new', repoHash: 'new' },
    ];
    const result = classifyAll(files);
    expect(result.find((c) => c.path === 'local.txt')?.class).toBe('local_added');
    expect(result.find((c) => c.path === 'repo.txt')?.class).toBe('repo_added');
    expect(result.find((c) => c.path === 'conflict.txt')?.class).toBe('conflict');
    expect(result.find((c) => c.path === 'same.txt')?.class).toBe('identical');
  });

  it('detects deletion scenarios: local deletion with unchanged repo', () => {
    const files: Scenario[] = [
      { path: 'deleted.txt', baselineHash: 'abc', localHash: undefined, repoHash: 'abc' },
    ];
    const result = classifyAll(files);
    expect(result[0].class).toBe('local_deleted');
  });

  it('detects deletion scenarios: repo deletion with unchanged live', () => {
    const files: Scenario[] = [
      { path: 'deleted.txt', baselineHash: 'abc', localHash: 'abc', repoHash: undefined },
    ];
    const result = classifyAll(files);
    expect(result[0].class).toBe('repo_deleted');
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