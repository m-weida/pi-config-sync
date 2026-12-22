import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { apply, setup, diff, sync } from '../src/sync.js';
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

describe('custom includes never override the hard exclusions', () => {
  let agentDir: string;

  beforeEach(async () => {
    agentDir = await mkdtemp(path.join(tmpdir(), 'pi-sync-excluded-'));
    await atomicWriteJson(path.join(agentDir, 'settings.json'), { theme: 'dark' });
  });

  afterEach(async () => {
    await fs.rm(agentDir, { recursive: true, force: true }).catch(() => {});
  });

  async function write(relativePath: string): Promise<void> {
    await fs.mkdir(path.dirname(path.join(agentDir, relativePath)), { recursive: true });
    await fs.writeFile(path.join(agentDir, relativePath), 'opaque\n');
  }

  /** A directory link: a junction on Windows, which needs no extra rights. */
  async function link(target: string, name: string): Promise<void> {
    await fs.symlink(target, path.join(agentDir, name), 'junction');
  }

  const repoFile = (name: string) => path.join(agentDir, '.pi-sync', 'repo', 'common', name);

  it.each(['auth.json', 'AUTH.JSON', '.env', '.ENV', '.env.local', 'certs/my.key', 'certs/my.KEY', 'sessions/a.jsonl', 'sessions'])(
    'setup refuses --include %s and creates no repository',
    async (include) => {
      await write(include === 'sessions' ? 'sessions/a.jsonl' : include);

      const result = await setup({ agentDir, includes: ['memory', include] });

      expect(result.success).toBe(false);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toContain(path.normalize(include));
      expect(existsSync(path.join(agentDir, '.pi-sync', 'repo'))).toBe(false);
    },
  );

  it('refuses an excluded file spelled with different casing', async () => {
    await write('auth.json');
    // Only refers to the same file on case-insensitive file systems.
    if (!existsSync(path.join(agentDir, 'AUTH.JSON'))) return;

    expect((await setup({ agentDir, includes: ['AUTH.JSON'] })).success).toBe(false);
  });

  it('refuses a link to an excluded directory', async () => {
    await write('sessions/a.jsonl');
    await link(path.join(agentDir, 'sessions'), 'history');

    expect((await setup({ agentDir, includes: ['history'] })).success).toBe(false);
  });

  it.each(['git', 'bin', 'cache'])('accepts a link to an unrelated outside directory named %s', async (name) => {
    const outside = path.join(await mkdtemp(path.join(tmpdir(), 'pi-sync-outside-')), name);
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'note.md'), 'shared\n');
    await link(outside, 'shared');

    expect((await setup({ agentDir, includes: ['shared'] })).success).toBe(true);
    expect(await fs.readFile(repoFile('shared/note.md'), 'utf8')).toBe('shared\n');
    await fs.rm(path.dirname(outside), { recursive: true, force: true });
  });

  // Setup refuses such links now, but devices that already use one must keep
  // working: treating it as excluded later looks like a deletion.
  it('keeps syncing a link that an older version accepted', async () => {
    await write('history/a.jsonl');
    expect((await setup({ agentDir, includes: ['history'] })).success).toBe(true);
    await fs.rm(path.join(agentDir, 'history'), { recursive: true });
    await write('sessions/a.jsonl');
    await link(path.join(agentDir, 'sessions'), 'history');

    const live = path.join(agentDir, 'sessions', 'a.jsonl');
    for (const edit of ['edit 1\n', 'edit 2\n']) {
      await fs.writeFile(live, edit);
      expect((await sync({ agentDir })).success).toBe(true);
      expect(await fs.readFile(live, 'utf8')).toBe(edit);
      expect(await fs.readFile(repoFile('history/a.jsonl'), 'utf8')).toBe(edit);
    }
    expect((await apply({ agentDir })).success).toBe(true);
    expect(await fs.readFile(live, 'utf8')).toBe('edit 2\n');
  });

  it('blocks a private key placed directly in the repository folder', async () => {
    expect((await setup({ agentDir })).success).toBe(true);
    await fs.mkdir(repoFile('skills'), { recursive: true });
    await fs.writeFile(repoFile('skills/Server.KEY'), ['-----BEGIN', 'PRIVATE KEY-----'].join(' '));

    const result = await sync({ agentDir });

    expect(result.success).toBe(false);
    expect(result.errors.join('\n')).toContain('Server.KEY');
  });

  it('warns about excluded files that an older version uploaded', async () => {
    expect((await setup({ agentDir })).success).toBe(true);
    await fs.writeFile(repoFile('AUTH.JSON'), 'opaque\n');

    const result = await sync({ agentDir });

    expect(result.success).toBe(true);
    expect(result.warnings.join('\n')).toContain('common/AUTH.JSON');
    expect(existsSync(path.join(agentDir, 'AUTH.JSON'))).toBe(false);
  });

  it('sync neither uploads nor deletes an excluded file listed in an older config', async () => {
    await write('auth.json');
    expect((await setup({ agentDir })).success).toBe(true);
    const configFile = path.join(agentDir, '.pi-sync', 'config.json');
    const config = JSON.parse(await fs.readFile(configFile, 'utf8'));
    await atomicWriteJson(configFile, { ...config, includes: ['auth.json'] });

    for (let run = 0; run < 2; run++) {
      const result = await sync({ agentDir });
      expect(result.success).toBe(true);
      expect(result.warnings.join('\n')).toContain('auth.json');
      expect(existsSync(path.join(agentDir, 'auth.json'))).toBe(true);
      expect(existsSync(path.join(agentDir, '.pi-sync', 'repo', 'common', 'auth.json'))).toBe(false);
    }
  });
});
