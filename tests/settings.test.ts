import { describe, it, expect, beforeEach } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { atomicWriteJson, atomicWrite, readJson, ensureDir } from '../src/files.js';
import { IGNORED_SETTING_KEYS, DEFAULT_PLATFORM_SETTING_KEYS } from '../src/types.js';

function tmpDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'pi-sync-settings-'));
}

/**
 * Test helper: simulate the settings split/merge logic from sync.ts.
 * This is a unit test of the algorithm without the full sync machinery.
 */

async function splitSettings(
  liveSettings: Record<string, unknown>,
  platformSettingKeys: string[],
): Promise<{
  common: Record<string, unknown>;
  platform: Record<string, unknown>;
  local: Record<string, unknown>;
}> {
  const allPlatformKeys = new Set([
    ...platformSettingKeys,
    ...DEFAULT_PLATFORM_SETTING_KEYS,
  ]);
  const common: Record<string, unknown> = {};
  const platform: Record<string, unknown> = {};
  const local: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(liveSettings)) {
    if (IGNORED_SETTING_KEYS.has(key)) {
      local[key] = value;
    } else if (allPlatformKeys.has(key)) {
      platform[key] = value;
    } else {
      common[key] = value;
    }
  }

  return { common, platform, local };
}

function deepMerge(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value) &&
        typeof result[key] === 'object' && result[key] !== null && !Array.isArray(result[key])) {
      result[key] = deepMerge(result[key] as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      result[key] = value;
    }
  }
  return result;
}

async function mergeSettings(
  common: Record<string, unknown>,
  platform: Record<string, unknown>,
  existingLocal: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const merged = deepMerge(common, platform);
  // Strip all ignored keys from repo settings so legacy values never leak through
  for (const key of IGNORED_SETTING_KEYS) {
    delete merged[key];
  }
  for (const key of IGNORED_SETTING_KEYS) {
    if (key in existingLocal) {
      (merged as Record<string, unknown>)[key] = existingLocal[key];
    }
  }
  return merged;
}

describe('settings split/merge round-trip', () => {
  let dir: string;

  beforeEach(() => {
    dir = tmpDir();
  });

  it('splits settings into common, platform, and local', async () => {
    const liveSettings = {
      theme: 'dark',
      fontSize: 14,
      keybindings: 'vim',
      lastChangelogVersion: '1.0.0',
      trackingId: 'abc-123',
      editorFontFamily: 'Fira Code',
      shellPath: '/bin/zsh',
    };

    const platformSettingKeys = ['editorFontFamily', 'fontSize'];

    const { common, platform, local } = await splitSettings(liveSettings, platformSettingKeys);

    expect(common).toEqual({ theme: 'dark', keybindings: 'vim' });
    // shellPath is a default platform key
    expect(platform).toEqual({ editorFontFamily: 'Fira Code', fontSize: 14, shellPath: '/bin/zsh' });
    expect(local).toEqual({ lastChangelogVersion: '1.0.0', trackingId: 'abc-123' });
  });

  it('round-trips: split then merge produces original', async () => {
    const original = {
      theme: 'dark',
      fontSize: 14,
      lastChangelogVersion: '1.0.0',
      trackingId: 'abc-123',
    };

    const platformSettingKeys = ['fontSize'];

    const { common, platform } = await splitSettings(original, platformSettingKeys);
    // Note: fontSize is in platformSettingKeys, so it goes to platform even though it's also a default
    const merged = await mergeSettings(common, platform, { lastChangelogVersion: '1.0.0', trackingId: 'abc-123' });

    expect(merged).toEqual(original);
  });

  it('platform settings override common settings on merge', async () => {
    const common = { theme: 'dark', fontSize: 12 };
    const platform = { fontSize: 16 };
    const merged = await mergeSettings(common, platform, {});

    expect(merged).toEqual({ theme: 'dark', fontSize: 16 });
  });

  it('preserves ignored keys from existing local', async () => {
    const common = { theme: 'dark' };
    const platform = {};
    const existingLocal = { lastChangelogVersion: '2.0.0', trackingId: 'xyz' };
    const merged = await mergeSettings(common, platform, existingLocal);

    expect(merged.theme).toBe('dark');
    expect(merged.lastChangelogVersion).toBe('2.0.0');
    expect(merged.trackingId).toBe('xyz');
  });

  it('handles empty platform keys', async () => {
    const liveSettings = { theme: 'dark', fontSize: 14, lastChangelogVersion: '1.0.0' };
    const { common, platform } = await splitSettings(liveSettings, []);

    expect(common).toEqual({ theme: 'dark', fontSize: 14 });
    expect(platform).toEqual({});
  });

  it('handles empty settings', async () => {
    const { common, platform, local } = await splitSettings({}, []);
    expect(common).toEqual({});
    expect(platform).toEqual({});
    expect(local).toEqual({});
  });

  it('default platform keys are recognized', () => {
    expect(DEFAULT_PLATFORM_SETTING_KEYS).toContain('shellPath');
    expect(DEFAULT_PLATFORM_SETTING_KEYS).toContain('externalEditor');
    expect(DEFAULT_PLATFORM_SETTING_KEYS).toContain('npmCommand');
    expect(DEFAULT_PLATFORM_SETTING_KEYS).toContain('sessionDir');
    expect(DEFAULT_PLATFORM_SETTING_KEYS).toContain('httpProxy');
  });

  it('defaultModel is volatile: stays local and is never synced', async () => {
    // defaultModel is actually the currently-selected model; syncing it only
    // churns the private repo as the selection moves between devices.
    expect(IGNORED_SETTING_KEYS.has('defaultModel')).toBe(true);

    const liveSettings = {
      theme: 'dark',
      defaultModel: 'openrouter/auto-beta',
      shellPath: '/bin/zsh',
    };

    const { common, platform, local } = await splitSettings(liveSettings, []);
    expect(common).toEqual({ theme: 'dark' });
    expect(platform).toEqual({ shellPath: '/bin/zsh' });
    expect(local).toEqual({ defaultModel: 'openrouter/auto-beta' });
  });

  it('defaultModel is preserved from existing local on merge (not overwritten by repo)', async () => {
    const common = { theme: 'dark' };
    const platform = {};
    const existingLocal = { defaultModel: 'anthropic/claude-3.5-sonnet' };
    const merged = await mergeSettings(common, platform, existingLocal);

    expect(merged.defaultModel).toBe('anthropic/claude-3.5-sonnet');
  });

  it('defaultModel in repo common is stripped when not present locally (legacy repo cleanup)', async () => {
    // Legacy repo still has defaultModel in common/settings.json, but the
    // live settings.json on a fresh device doesn't have it yet. Merging must
    // NOT reintroduce the stale repo value.
    const common = { theme: 'dark', defaultModel: 'openrouter/legacy-model' };
    const platform = {};
    const existingLocal = { theme: 'light' };
    const merged = await mergeSettings(common, platform, existingLocal);

    expect(merged.theme).toBe('dark');
    expect(merged).not.toHaveProperty('defaultModel');
  });
});

describe('deep merge', () => {
  it('performs shallow merge at top level', () => {
    const result = deepMerge({ a: 1, b: 2 }, { b: 3, c: 4 });
    expect(result).toEqual({ a: 1, b: 3, c: 4 });
  });

  it('performs recursive deep merge', () => {
    const base = { editor: { fontSize: 14, fontFamily: 'Fira Code' }, theme: 'dark' };
    const override = { editor: { fontSize: 16 } };
    const result = deepMerge(base, override);
    expect(result).toEqual({ editor: { fontSize: 16, fontFamily: 'Fira Code' }, theme: 'dark' });
  });

  it('overrides non-object values at top level', () => {
    const result = deepMerge({ editor: { fontSize: 14 } }, { editor: 'disabled' });
    expect(result).toEqual({ editor: 'disabled' });
  });

  it('handles null values', () => {
    const result = deepMerge({ a: null }, { a: { b: 1 } });
    expect(result).toEqual({ a: { b: 1 } });
  });

  it('does not deep merge arrays', () => {
    const result = deepMerge({ items: [1, 2, 3] }, { items: [4, 5] });
    expect(result).toEqual({ items: [4, 5] });
  });
});

describe('settings file I/O', () => {
  it('writes and reads JSON settings', async () => {
    const dir = tmpDir();
    const filePath = path.join(dir, 'settings.json');
    const data = { theme: 'dark', fontSize: 14 };
    await atomicWriteJson(filePath, data);
    const read = await readJson<Record<string, unknown>>(filePath);
    expect(read).toEqual(data);
  });

  it('returns undefined for missing file', async () => {
    const result = await readJson(path.join(tmpDir(), 'nonexistent.json'));
    expect(result).toBeUndefined();
  });
});