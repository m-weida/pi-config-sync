import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { setup, diff } from '../src/sync.js';
import { atomicWriteJson } from '../src/files.js';

describe('custom include baselines', () => {
  it('records included files so a later local edit is not a conflict', async () => {
    const agentDir = await mkdtemp(path.join(tmpdir(), 'pi-sync-includes-'));
    await atomicWriteJson(path.join(agentDir, 'settings.json'), { theme: 'dark' });
    await fs.mkdir(path.join(agentDir, 'memory', 'daily'), { recursive: true });
    await fs.writeFile(path.join(agentDir, 'memory', 'daily', 'note.md'), 'before\n');

    const result = await setup({ agentDir, includes: ['memory'] });
    expect(result.success).toBe(true);

    const baseline = JSON.parse(await fs.readFile(path.join(agentDir, '.pi-sync', 'baseline.json'), 'utf8'));
    expect(baseline.files).toContainEqual(expect.objectContaining({ path: 'memory/daily/note.md' }));

    await fs.writeFile(path.join(agentDir, 'memory', 'daily', 'note.md'), 'after\n');
    const changes = await diff({ agentDir });
    expect(changes).toContainEqual(expect.objectContaining({
      path: 'memory/daily/note.md',
      change: 'modify',
      direction: 'local→repo',
    }));
  });
});
