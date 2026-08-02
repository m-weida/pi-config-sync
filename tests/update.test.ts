import { describe, expect, it } from 'vitest';
import {
  CHECK_INTERVAL_MS,
  decideUpdateAction,
  isNewerVersion,
  type UpdateCheckCache,
} from '../src/update.js';

describe('isNewerVersion', () => {
  it('detects newer patch/minor/major', () => {
    expect(isNewerVersion('1.0.1', '1.0.0')).toBe(true);
    expect(isNewerVersion('1.1.0', '1.0.9')).toBe(true);
    expect(isNewerVersion('2.0.0', '1.9.9')).toBe(true);
  });

  it('rejects equal, older, and malformed input', () => {
    expect(isNewerVersion('1.0.0', '1.0.0')).toBe(false);
    expect(isNewerVersion('1.0.0', '1.0.1')).toBe(false);
    expect(isNewerVersion('0.9.9', '1.0.0')).toBe(false);
    expect(isNewerVersion('abc', '1.0.0')).toBe(false);
  });
});

describe('decideUpdateAction', () => {
  const now = Date.parse('2026-08-02T12:00:00Z');
  const fresh = (remoteVersion?: string): UpdateCheckCache => ({
    checkedAt: new Date(now - 60_000).toISOString(),
    remoteVersion,
  });
  const stale = (remoteVersion?: string): UpdateCheckCache => ({
    checkedAt: new Date(now - CHECK_INTERVAL_MS - 60_000).toISOString(),
    remoteVersion,
  });

  it('updates when the cache knows a newer remote version, even if fresh', () => {
    expect(decideUpdateAction(now, fresh('1.1.0'), '1.0.1')).toBe('update');
  });

  it('rechecks when the cache is missing, stale, or unparseable', () => {
    expect(decideUpdateAction(now, undefined, '1.0.1')).toBe('recheck');
    expect(decideUpdateAction(now, stale(), '1.0.1')).toBe('recheck');
    expect(decideUpdateAction(now, { checkedAt: 'garbage' }, '1.0.1')).toBe('recheck');
  });

  it('does nothing when fresh and up to date (incl. failed fetch = no remoteVersion)', () => {
    expect(decideUpdateAction(now, fresh('1.0.1'), '1.0.1')).toBe('none');
    expect(decideUpdateAction(now, fresh('1.0.0'), '1.0.1')).toBe('none');
    expect(decideUpdateAction(now, fresh(), '1.0.1')).toBe('none');
  });

  it('keeps retrying update (not recheck) until the installed version catches up', () => {
    expect(decideUpdateAction(now, stale('1.1.0'), '1.0.1')).toBe('update');
    expect(decideUpdateAction(now, fresh('1.1.0'), '1.1.0')).toBe('none');
  });
});
