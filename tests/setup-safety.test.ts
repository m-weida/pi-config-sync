import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { atomicWriteJson, ensureDir, readJson } from '../src/files.js';
import { apply, setup, sync, type SyncOptions } from '../src/sync.js';

// Assembled at runtime so the source never contains a token-shaped literal.
const FAKE_TOKEN = `ghp_${'a'.repeat(36)}`;

let base: string;

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'pi-setup-safety-'));
});

afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true }).catch(() => {});
});

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf-8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

/** A device that has never run setup. The shared fixtures are already configured. */
async function createFreshDevice(settings: Record<string, unknown>): Promise<{ agentDir: string; remoteDir: string }> {
  const agentDir = path.join(base, 'agent-a');
  const remoteDir = path.join(base, 'remote.git');
  await atomicWriteJson(path.join(agentDir, 'settings.json'), settings);
  git(base, 'init', '--bare', '-b', 'main', remoteDir);
  return { agentDir, remoteDir };
}

describe('setup blocks secrets before the first commit', () => {
  let agentDir: string;
  let remoteDir: string;
  let repo: string;

  beforeEach(async () => {
    ({ agentDir, remoteDir } = await createFreshDevice({ theme: 'dark' }));
    repo = path.join(agentDir, '.pi-sync', 'repo');
  });

  const remoteSetup = (extra: Partial<SyncOptions> = {}) =>
    setup({ agentDir, repoUrl: remoteDir, device: 'dev', branch: 'main', ...extra });

  it('pushes nothing to an empty remote and leaves the device unconfigured', async () => {
    const agentsFile = path.join(agentDir, 'AGENTS.md');
    await fs.writeFile(agentsFile, `Use ${FAKE_TOKEN}\n`);

    const result = await remoteSetup();

    expect(result.success).toBe(false);
    expect(result.errors.join('\n')).toContain('AGENTS.md');
    expect(result.errors.join('\n')).not.toContain(FAKE_TOKEN);
    expect(git(remoteDir, 'for-each-ref')).toBe('');
    expect(existsSync(repo)).toBe(false);
    expect(existsSync(path.join(agentDir, '.pi-sync', 'config.json'))).toBe(false);
    expect(await fs.readFile(agentsFile, 'utf-8')).toContain(FAKE_TOKEN);
  });

  it('commits nothing when set up without a remote', async () => {
    await fs.writeFile(path.join(agentDir, 'AGENTS.md'), `Use ${FAKE_TOKEN}\n`);

    const result = await setup({ agentDir, device: 'dev', branch: 'main' });

    expect(result.success).toBe(false);
    expect(existsSync(repo)).toBe(false);
  });

  it('commits nothing into an existing repository without commits', async () => {
    await ensureDir(repo);
    git(repo, 'init', '-b', 'main');
    await fs.writeFile(path.join(agentDir, 'AGENTS.md'), `Use ${FAKE_TOKEN}\n`);

    const result = await remoteSetup();

    expect(result.success).toBe(false);
    expect(git(repo, 'rev-list', '--all')).toBe('');
    expect(existsSync(path.join(repo, 'common'))).toBe(false);
  });

  it('reports every affected file, including settings.json and custom includes', async () => {
    await atomicWriteJson(path.join(agentDir, 'settings.json'), { theme: 'dark', apiKey: 'not-a-real-key' });
    await fs.writeFile(path.join(agentDir, 'models.json'), JSON.stringify({ note: FAKE_TOKEN }));

    const result = await remoteSetup({ includes: ['models.json'] });

    expect(result.success).toBe(false);
    expect(result.errors).toHaveLength(2);
    expect(result.errors.join('\n')).toContain('settings.json');
    expect(result.errors.join('\n')).toContain('models.json');
    expect(git(remoteDir, 'for-each-ref')).toBe('');
  });

  it('blocks leftovers of an earlier failed setup that no longer exist on the device', async () => {
    await ensureDir(repo);
    git(repo, 'init', '-b', 'main');
    await ensureDir(path.join(repo, 'common', 'skills'));
    await fs.writeFile(path.join(repo, 'common', 'skills', 'old.md'), FAKE_TOKEN);

    const result = await remoteSetup();

    expect(result.success).toBe(false);
    expect(result.errors.join('\n')).toContain('old.md');
    expect(git(repo, 'rev-list', '--all')).toBe('');
  });

  it('accepts environment variable references, which contain no secret', async () => {
    await atomicWriteJson(path.join(agentDir, 'models.json'), {
      providers: { a: { apiKey: '$MY_API_KEY' }, b: { apiKey: '${OTHER_KEY}' } },
    });

    expect((await remoteSetup({ includes: ['models.json'] })).success).toBe(true);
  });

  it('succeeds on a second attempt once the secret is removed', async () => {
    const agentsFile = path.join(agentDir, 'AGENTS.md');
    await fs.writeFile(agentsFile, `Use ${FAKE_TOKEN}\n`);
    expect((await remoteSetup()).success).toBe(false);

    await fs.writeFile(agentsFile, '# Clean\n');
    const result = await remoteSetup();

    expect(result).toMatchObject({ success: true, initialized: true });
    expect(git(remoteDir, 'show', 'main:common/AGENTS.md')).toBe('# Clean');
  });
});

describe('settings.json is backed up before it is overwritten', () => {
  let remoteDir: string;
  let agentA: string;
  let agentB: string;
  let settingsB: string;

  beforeEach(async () => {
    const first = await createFreshDevice({ theme: 'dark' });
    remoteDir = first.remoteDir;
    agentA = first.agentDir;
    expect((await setup({ agentDir: first.agentDir, repoUrl: remoteDir, device: 'a', branch: 'main' })).success).toBe(true);
    agentB = path.join(base, 'agent-b');
    settingsB = path.join(agentB, 'settings.json');
    await ensureDir(agentB);
  });

  const setupB = () => setup({ agentDir: agentB, repoUrl: remoteDir, device: 'b', branch: 'main' });

  async function settingsBackups(): Promise<string[]> {
    const dir = path.join(agentB, '.pi-sync', 'backups');
    const names = (await fs.readdir(dir, { recursive: true })).filter((name) => name.endsWith('-settings.json')).sort();
    return Promise.all(names.map((name) => fs.readFile(path.join(dir, name), 'utf-8')));
  }

  it('backs up local settings when a second device joins', async () => {
    const original = JSON.stringify({ theme: 'light', myLocalKey: 'keep me' });
    await fs.writeFile(settingsB, original);

    expect((await setupB()).success).toBe(true);

    expect(await readJson(settingsB)).toEqual({ theme: 'dark' });
    expect(await settingsBackups()).toEqual([original]);
  });

  it('backs up local edits before apply overwrites them', async () => {
    expect((await setupB()).success).toBe(true);
    const edited = JSON.stringify({ theme: 'solarized' });
    await fs.writeFile(settingsB, edited);

    expect((await apply({ agentDir: agentB })).success).toBe(true);

    expect(await readJson(settingsB)).toEqual({ theme: 'dark' });
    expect(await settingsBackups()).toEqual([edited]);
  });

  it('backs up a settings file that is not valid JSON', async () => {
    const broken = '{ "theme": "light", // comment\n}';
    await fs.writeFile(settingsB, broken);

    expect((await setupB()).success).toBe(true);

    expect(await settingsBackups()).toEqual([broken]);
  });

  it('backs up once when sync brings in remote settings, and not again afterwards', async () => {
    expect((await setupB()).success).toBe(true);
    const before = await fs.readFile(settingsB, 'utf-8');
    await atomicWriteJson(path.join(agentA, 'settings.json'), { theme: 'solarized' });
    expect((await sync({ agentDir: agentA })).success).toBe(true);

    expect((await sync({ agentDir: agentB })).success).toBe(true);
    expect((await sync({ agentDir: agentB })).success).toBe(true);

    expect(await readJson(settingsB)).toEqual({ theme: 'solarized' });
    expect(await settingsBackups()).toEqual([before]);
  });

  // Flattened names can collide or exceed the file name limit. A path that long
  // needs core.longpaths on Windows, so this checks the structure instead.
  it('keeps the directory structure of backed up files', async () => {
    const nested = path.join('skills', 'demo', 'SKILL.md');
    await ensureDir(path.dirname(path.join(agentA, nested)));
    await fs.writeFile(path.join(agentA, nested), 'shared');
    expect((await sync({ agentDir: agentA })).success).toBe(true);
    expect((await setupB()).success).toBe(true);
    await fs.writeFile(path.join(agentB, nested), 'edited');

    expect((await apply({ agentDir: agentB })).success).toBe(true);

    const backups = path.join(agentB, '.pi-sync', 'backups');
    const backup = (await fs.readdir(backups, { recursive: true })).find((name) => name.endsWith(`-${nested}`));
    expect(backup).toBeDefined();
    expect(await fs.readFile(path.join(backups, backup!), 'utf-8')).toBe('edited');
  });

  it('creates no backup when only formatting or key order differs', async () => {
    await fs.writeFile(settingsB, '{"trackingId":"local","theme":"dark"}');

    expect((await setupB()).success).toBe(true);

    expect(await readJson(settingsB)).toEqual({ theme: 'dark', trackingId: 'local' });
    expect(await settingsBackups()).toEqual([]);
  });
});
