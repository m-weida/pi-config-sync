import { describe, it, expect, afterAll } from 'vitest';
import * as path from 'node:path';
import * as fsp from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fetchRemote, status, sync } from '../src/sync.js';
import * as git from '../src/git.js';
import { createBareAgent } from './fixtures.js';
const roots = [];
function tempRoot() {
    const root = mkdtempSync(path.join(tmpdir(), 'pi-sync-remote-status-'));
    roots.push(root);
    return root;
}
afterAll(async () => {
    await Promise.all(roots.map((root) => fsp.rm(root, { recursive: true, force: true }).catch(() => { })));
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
    it('fetchRemote is a no-op without a configured remote', async () => {
        const root = tempRoot();
        const agentDir = path.join(root, 'agent');
        expect(await fetchRemote({ agentDir })).toBe(false);
    });
});
//# sourceMappingURL=remote-status.test.js.map