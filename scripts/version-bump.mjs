#!/usr/bin/env node
/**
 * Automatic version bumping.
 *
 * Runs in the Release workflow on every push to main. Computes the next
 * version from the conventional-commit messages since the last `v*` tag,
 * writes it into package.json, and prints it for the workflow to tag.
 *
 * Bump rules (deliberately simple):
 *   any commit with `BREAKING CHANGE` / `BREAKING-CHANGE` in the body,
 *     or a `!` before the colon (`feat!:` / `fix(api)!:`)  → major
 *   else any commit whose subject starts with `feat`        → minor
 *   else                                                    → patch
 *
 * Patch is the safe default: a change that isn't marked always bumps, so
 * the version on main can never stay stale (the drift detectors — pi's
 * update check, the repo manifest, `pi-sync doctor`, and the CLI
 * self-update — all key off it).
 *
 * Usage:  node scripts/version-bump.mjs
 * Self-check:  node scripts/version-bump.mjs --selfcheck
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const RELEASE_PREFIX = 'chore(release):';

function parseVersion(v) {
  const parts = v.split('.').map((p) => parseInt(p, 10) || 0);
  while (parts.length < 3) parts.push(0);
  return parts.slice(0, 3);
}

/** Pure: compute the next version from a current version and commit messages. Exported for tests. */
export function computeBump(currentVersion, messages) {
  const relevant = messages.filter((m) => !m.startsWith(RELEASE_PREFIX));
  const [major, minor, patch] = parseVersion(currentVersion);

  const isBreaking = (m) =>
    /^[A-Za-z]+(\([^)]*\))?!:/m.test(m) || m.includes('BREAKING CHANGE') || m.includes('BREAKING-CHANGE');
  const isFeat = (m) => /^feat(\([^)]*\))?:/m.test(m);

  if (relevant.some(isBreaking)) return `${major + 1}.0.0`;
  if (relevant.some(isFeat)) return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

/** Commit messages (subject + body, NUL-separated) since the last v* tag, or all if none. */
function commitsSinceLastTag() {
  let range;
  try {
    const tag = execFileSync('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    range = `${tag}..HEAD`;
  } catch {
    range = 'HEAD'; // no tags yet
  }
  const out = execFileSync('git', ['log', '--format=%B%x00', range], { encoding: 'utf8' });
  return out.split('\0').map((m) => m.trim()).filter(Boolean);
}

function main() {
  const pkgPath = path.resolve('package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const next = computeBump(pkg.version, commitsSinceLastTag());
  if (next === pkg.version) {
    console.log(`unchanged:${pkg.version}`);
    return;
  }
  pkg.version = next;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  console.log(next);
}

// ponytail: smallest runnable check — run via --selfcheck, no framework needed here;
// the vitest suite (tests/version-bump.test.ts) covers the same pure function.
function selfcheck() {
  const eq = (got, want, label) => {
    if (got !== want) throw new Error(`${label}: got ${got}, want ${want}`);
  };
  eq(computeBump('1.1.0', ['fix: something']), '1.1.1', 'patch default');
  eq(computeBump('1.1.0', ['feat: new thing']), '1.2.0', 'feat → minor');
  eq(computeBump('1.1.0', ['feat!: break', 'fix: x']), '2.0.0', 'bang → major');
  eq(computeBump('1.1.0', ['fix: x\n\nBREAKING CHANGE: api gone']), '2.0.0', 'body → major');
  eq(computeBump('1.1.0', ['chore(release): 1.1.0', 'fix: x']), '1.1.1', 'release commits ignored');
  eq(computeBump('1.1.0', ['chore(release): 1.1.0']), '1.1.1', 'only release commits still patch');
  console.log('selfcheck ok');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  if (process.argv.includes('--selfcheck')) selfcheck();
  else main();
}
