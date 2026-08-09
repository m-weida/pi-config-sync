import { describe, it, expect, afterAll } from 'vitest';
import * as path from 'node:path';
import * as fsp from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fetchRemote, removeStaleLiveFile, status, sync } from '../src/sync.js';
import type { Baseline } from '../src/types.js';
import * as git from '../src/git.js';
import { createBareAgent } from './fixtures.js';
import { sha256 } from '../src/files.js';

const roots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'pi-sync-remote-status-'));
  roots.push(root);
  return root;
}

afterAll(async () => {
  await Promise.all(roots.map((root) => fsp.rm(root, { recursive: true, force: true }).catch(() => {})));
});

describe('remote ahead/behind status', () => {
  it("reports outofsync only after fetchRemote picks up another device's push", async () => {
    const root = tempRoot();
    const { agentDir, remoteDir } = await createBareAgent(root, { theme: 'dark' });

    // Another device clones, commits, and pushes a change.
    const otherDir = path.join(root, 'other-device');
    await git.clone(remoteDir, otherDir, 'main');
    await fsp.writeFile(path.join(otherDir, 'common', 'AGENTS.md'), '# other device\n');
    await git.addAll(otherDir);
    await git.commit(otherDir, 'other device change');
    await git.push(otherDir, 'origin', 'main');

    // status() performs no network I/O: the push is invisible before a fetch.
    const before = await status({ agentDir });
    expect(before.status).toBe('idle');
    expect(before.behind ?? 0).toBe(0);

    expect(await fetchRemote({ agentDir })).toBe(true);

    const after = await status({ agentDir });
    expect(after.behind).toBe(1);
    expect(after.status).toBe('outofsync');

    // Syncing merges the remote change and returns to idle.
    const result = await sync({ agentDir });
    expect(result.success).toBe(true);
    const synced = await status({ agentDir });
    expect(synced.status).toBe('idle');
  });

  it('reports dirty while local commits are unpushed', async () => {
    const root = tempRoot();
    const { agentDir } = await createBareAgent(root, { theme: 'dark' });
    const repo = path.join(agentDir, '.pi-sync', 'repo');

    // Direct repo edit, committed but not pushed.
    await fsp.writeFile(path.join(repo, 'common', 'NOTES.md'), 'notes\n');
    await git.addAll(repo);
    await git.commit(repo, 'local direct edit');

    const report = await status({ agentDir });
    expect(report.ahead).toBe(1);
    expect(report.status).toBe('dirty');

    await git.push(repo, 'origin', 'main');
    const pushed = await status({ agentDir });
    expect(pushed.ahead).toBe(0);
    expect(pushed.status).toBe('idle');
  });

  it('propagates a remote deletion when the live and repo files were identical before merge', async () => {
    const root = tempRoot();
    const { agentDir, remoteDir } = await createBareAgent(root, { theme: 'dark' });
    const managedPath = 'common/AGENTS.md';
    const liveFile = path.join(agentDir, 'AGENTS.md');

    // Establish a baseline where live and repo contain identical content;
    // the remote deletion is then classified after the merge.
    await fsp.writeFile(liveFile, 'stale content\n');
    expect((await sync({ agentDir })).success).toBe(true);
    expect(await fsp.readFile(path.join(agentDir, '.pi-sync', 'repo', managedPath), 'utf8')).toBe('stale content\n');
    const baseline = JSON.parse(await fsp.readFile(path.join(agentDir, '.pi-sync', 'baseline.json'), 'utf8')) as Baseline;
    expect(baseline.files).toContainEqual({ path: 'AGENTS.md', hash: expect.any(String) });

    const otherDir = path.join(root, 'other-device');
    await git.clone(remoteDir, otherDir, 'main');
    await fsp.rm(path.join(otherDir, managedPath));
    await git.addAll(otherDir);
    await git.commit(otherDir, 'delete managed file');
    await git.push(otherDir, 'origin', 'main');

    const result = await sync({ agentDir });
    expect(result.success).toBe(true);
    expect(result.changes).toContainEqual({ path: 'AGENTS.md', action: 'removed', source: 'repo' });
    expect(await fsp.access(liveFile).then(() => true, () => false)).toBe(false);

    const backupFiles = await fsp.readdir(path.join(agentDir, '.pi-sync', 'backups'));
    const backup = backupFiles.find((file) => file.endsWith('AGENTS.md'));
    expect(backup).toBeDefined();
    expect(await fsp.readFile(path.join(agentDir, '.pi-sync', 'backups', backup!), 'utf8')).toBe('stale content\n');

    // The first device must not re-add the deletion when it pushes.
    const verifyDir = path.join(root, 'verify-device');
    await git.clone(remoteDir, verifyDir, 'main');
    expect(await fsp.access(path.join(verifyDir, managedPath)).then(() => true, () => false)).toBe(false);
  });

  it('does not resurrect a remote deletion arriving with no baseline entry', async () => {
    const root = tempRoot();
    const { agentDir, remoteDir } = await createBareAgent(root, { theme: 'dark' });
    const liveFile = path.join(agentDir, 'AGENTS.md');
    const repoFile = path.join(agentDir, '.pi-sync', 'repo', 'common', 'AGENTS.md');
    await fsp.writeFile(liveFile, 'stale content\n');
    expect((await sync({ agentDir })).success).toBe(true);

    const baselinePath = path.join(agentDir, '.pi-sync', 'baseline.json');
    const baseline = JSON.parse(await fsp.readFile(baselinePath, 'utf8')) as { files: { path: string; hash: string }[] };
    baseline.files = baseline.files.filter((file) => file.path !== 'AGENTS.md');
    await fsp.writeFile(baselinePath, JSON.stringify(baseline, null, 2) + '\n');

    const otherDir = path.join(root, 'other-device-missing-baseline');
    await git.clone(remoteDir, otherDir, 'main');
    await fsp.rm(path.join(otherDir, 'common', 'AGENTS.md'));
    await git.addAll(otherDir);
    await git.commit(otherDir, 'delete managed file');
    await git.push(otherDir, 'origin', 'main');

    const result = await sync({ agentDir });
    expect(result.success).toBe(true);
    expect(result.changes).toContainEqual({ path: 'AGENTS.md', action: 'removed', source: 'repo' });
    expect(await fsp.access(liveFile).then(() => true, () => false)).toBe(false);
    expect(await fsp.access(repoFile).then(() => true, () => false)).toBe(false);
  });

  it('removes an unchanged stale file when repo and baseline already lack it', async () => {
    const root = tempRoot();
    const { agentDir } = await createBareAgent(root, { theme: 'dark' });
    const liveFile = path.join(agentDir, 'AGENTS.md');
    const repo = path.join(agentDir, '.pi-sync', 'repo');
    const repoFile = path.join(repo, 'common', 'AGENTS.md');
    await fsp.writeFile(liveFile, 'stale content\n');
    expect((await sync({ agentDir })).success).toBe(true);
    await fsp.rm(repoFile);
    await git.addAll(repo);
    await git.commit(repo, 'delete managed file');

    const baselinePath = path.join(agentDir, '.pi-sync', 'baseline.json');
    const baseline = JSON.parse(await fsp.readFile(baselinePath, 'utf8')) as { files: { path: string; hash: string }[] };
    baseline.files = baseline.files.filter((file) => file.path !== 'AGENTS.md');
    await fsp.writeFile(baselinePath, JSON.stringify(baseline, null, 2) + '\n');

    const result = await sync({ agentDir });
    expect(result.success).toBe(true);
    expect(result.changes).toContainEqual({ path: 'AGENTS.md', action: 'removed', source: 'repo' });
    expect(await fsp.access(liveFile).then(() => true, () => false)).toBe(false);
    expect(await fsp.access(repoFile).then(() => true, () => false)).toBe(false);
  });

  it('keeps an edited local replacement of a previously deleted file', async () => {
    const root = tempRoot();
    const { agentDir } = await createBareAgent(root, { theme: 'dark' });
    const liveFile = path.join(agentDir, 'AGENTS.md');
    const repo = path.join(agentDir, '.pi-sync', 'repo');
    await fsp.writeFile(liveFile, 'old content\n');
    expect((await sync({ agentDir })).success).toBe(true);
    await fsp.rm(path.join(repo, 'common', 'AGENTS.md'));
    await git.addAll(repo);
    await git.commit(repo, 'delete managed file');

    const baselinePath = path.join(agentDir, '.pi-sync', 'baseline.json');
    const baseline = JSON.parse(await fsp.readFile(baselinePath, 'utf8')) as { files: { path: string; hash: string }[] };
    baseline.files = baseline.files.filter((file) => file.path !== 'AGENTS.md');
    await fsp.writeFile(baselinePath, JSON.stringify(baseline, null, 2) + '\n');
    await fsp.writeFile(liveFile, 'intentional replacement\n');

    expect((await sync({ agentDir })).success).toBe(true);
    expect(await fsp.readFile(path.join(repo, 'common', 'AGENTS.md'), 'utf8')).toBe('intentional replacement\n');
    expect(await fsp.readFile(liveFile, 'utf8')).toBe('intentional replacement\n');
  });

  it('reports a local edit versus an incoming remote deletion as a conflict', async () => {
    const root = tempRoot();
    const { agentDir, remoteDir } = await createBareAgent(root, { theme: 'dark' });
    const liveFile = path.join(agentDir, 'AGENTS.md');
    await fsp.writeFile(liveFile, 'baseline content\n');
    expect((await sync({ agentDir })).success).toBe(true);
    await fsp.writeFile(liveFile, 'local edit\n');

    const otherDir = path.join(root, 'other-device-conflicting-deletion');
    await git.clone(remoteDir, otherDir, 'main');
    await fsp.rm(path.join(otherDir, 'common', 'AGENTS.md'));
    await git.addAll(otherDir);
    await git.commit(otherDir, 'delete managed file');
    await git.push(otherDir, 'origin', 'main');

    const result = await sync({ agentDir });
    expect(result.success).toBe(false);
    expect(result.status).toBe('conflict');
    expect(await fsp.readFile(liveFile, 'utf8')).toBe('local edit\n');
  });

  it('normalizes legacy Windows separators in baseline paths', async () => {
    const root = tempRoot();
    const { agentDir } = await createBareAgent(root, { theme: 'dark' });
    const liveFile = path.join(agentDir, 'extensions', 'example.ts');
    await fsp.mkdir(path.dirname(liveFile), { recursive: true });
    await fsp.writeFile(liveFile, 'before\n');
    expect((await sync({ agentDir })).success).toBe(true);

    const baselinePath = path.join(agentDir, '.pi-sync', 'baseline.json');
    const baseline = JSON.parse(await fsp.readFile(baselinePath, 'utf8')) as { files: { path: string; hash: string }[] };
    const entry = baseline.files.find((file) => file.path === 'extensions/example.ts');
    expect(entry).toBeDefined();
    entry!.path = 'extensions\\example.ts';
    await fsp.writeFile(baselinePath, JSON.stringify(baseline, null, 2) + '\n');
    await fsp.writeFile(liveFile, 'after\n');

    const result = await sync({ agentDir });
    expect(result.success).toBe(true);
    expect(await fsp.readFile(path.join(agentDir, '.pi-sync', 'repo', 'common', 'extensions', 'example.ts'), 'utf8')).toBe('after\n');
  });

  it('guards stale-file removal when the live file changes after classification', async () => {
    const root = tempRoot();
    const { agentDir } = await createBareAgent(root, { theme: 'dark' });
    const liveFile = path.join(agentDir, 'AGENTS.md');
    await fsp.writeFile(liveFile, 'unchanged stale content\n');
    const hash = await sha256(liveFile);

    expect(await removeStaleLiveFile(agentDir, 'AGENTS.md', hash)).toBe('removed');
    expect(await fsp.access(liveFile).then(() => true, () => false)).toBe(false);
    const backupFiles = await fsp.readdir(path.join(agentDir, '.pi-sync', 'backups'));
    expect(backupFiles.some((file) => file.endsWith('AGENTS.md'))).toBe(true);

    await fsp.writeFile(liveFile, 'edited while sync was running\n');
    expect(await removeStaleLiveFile(agentDir, 'AGENTS.md', hash)).toBe('conflict');
    expect(await fsp.readFile(liveFile, 'utf8')).toBe('edited while sync was running\n');
  });

  it('fetchRemote is a no-op without a configured remote', async () => {
    const root = tempRoot();
    const agentDir = path.join(root, 'agent');
    expect(await fetchRemote({ agentDir })).toBe(false);
  });
});
