import { describe, expect, it } from 'vitest';
import { computeBump } from '../scripts/version-bump.mjs';

describe('computeBump', () => {
  it('defaults to patch for unmarked changes', () => {
    expect(computeBump('1.1.0', ['fix: something'])).toBe('1.1.1');
    expect(computeBump('1.1.0', ['docs: typo', 'refactor: cleanup'])).toBe('1.1.1');
    expect(computeBump('0.0.0', [])).toBe('0.0.1');
  });

  it('bumps minor when any commit is a feat', () => {
    expect(computeBump('1.1.0', ['feat: new thing'])).toBe('1.2.0');
    expect(computeBump('1.1.9', ['fix: x', 'feat(cli): flag'])).toBe('1.2.0');
  });

  it('bumps major on breaking markers', () => {
    expect(computeBump('1.1.0', ['feat!: drop old api'])).toBe('2.0.0');
    expect(computeBump('1.1.0', ['fix(sync)!: change format'])).toBe('2.0.0');
    expect(computeBump('1.1.0', ['fix: x\n\nBREAKING CHANGE: api gone'])).toBe('2.0.0');
    expect(computeBump('1.1.0', ['fix: x\n\nBREAKING-CHANGE: api gone'])).toBe('2.0.0');
  });

  it('ignores its own release commits when deciding the level', () => {
    expect(computeBump('1.1.0', ['chore(release): 1.1.0', 'feat: x'])).toBe('1.2.0');
    // …but still bumps (patch) so a release commit alone never leaves main stale.
    expect(computeBump('1.1.0', ['chore(release): 1.1.0'])).toBe('1.1.1');
  });

  it('handles malformed versions defensively', () => {
    expect(computeBump('1.2', ['fix: x'])).toBe('1.2.1');
  });
});
