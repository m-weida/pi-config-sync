import { describe, it, expect } from 'vitest';
import { isLocalPackageSpec, canonicalRepoId, readInstalledPackage, resolveSelfPackageRoot, classifyInstallRoot, isPiExtensionCloneRoot, piExtensionClonePath, normalizeInstallSpecs, resolveInstallUrl, } from '../src/install.js';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { atomicWriteJson, ensureDir } from '../src/files.js';
describe('isLocalPackageSpec', () => {
    it('flags relative paths', () => {
        expect(isLocalPackageSpec('./pi-config-sync')).toBe(true);
        expect(isLocalPackageSpec('../pi-config-sync')).toBe(true);
        expect(isLocalPackageSpec('.')).toBe(true);
        expect(isLocalPackageSpec('..')).toBe(true);
    });
    it('flags absolute and home paths', () => {
        expect(isLocalPackageSpec('/Users/x/pi-config-sync')).toBe(true);
        expect(isLocalPackageSpec('~/pi-config-sync')).toBe(true);
    });
    it('flags link: and file: protocols', () => {
        expect(isLocalPackageSpec('link:pi-config-sync')).toBe(true);
        expect(isLocalPackageSpec('file:///repo/pi-config-sync')).toBe(true);
    });
    it('flags Windows drive and backslash paths', () => {
        expect(isLocalPackageSpec('C:\\repo\\pi-config-sync')).toBe(true);
        expect(isLocalPackageSpec('C:/repo/pi-config-sync')).toBe(true);
        expect(isLocalPackageSpec('..\\..\\pi-config-sync')).toBe(true);
    });
    it('accepts shared remote specs', () => {
        expect(isLocalPackageSpec('git:https://github.com/m-weida/pi-config-sync.git')).toBe(false);
        expect(isLocalPackageSpec('https://github.com/m-weida/pi-config-sync.git')).toBe(false);
        expect(isLocalPackageSpec('git@github.com:m-weida/pi-config-sync.git')).toBe(false);
        expect(isLocalPackageSpec('npm:@m-weida/pi-config-sync')).toBe(false);
        expect(isLocalPackageSpec('github.com/m-weida/pi-config-sync')).toBe(false);
    });
});
describe('canonicalRepoId', () => {
    it('normalizes pi git: shorthand', () => {
        expect(canonicalRepoId('git:https://github.com/m-weida/pi-config-sync.git')).toBe('github.com/m-weida/pi-config-sync');
    });
    it('normalizes https and ssh forms to the same id', () => {
        const expected = 'github.com/m-weida/pi-config-sync';
        expect(canonicalRepoId('https://github.com/m-weida/pi-config-sync.git')).toBe(expected);
        expect(canonicalRepoId('git@github.com:m-weida/pi-config-sync.git')).toBe(expected);
        expect(canonicalRepoId('ssh://git@github.com/m-weida/pi-config-sync.git')).toBe(expected);
        expect(canonicalRepoId('github.com/m-weida/pi-config-sync')).toBe(expected);
    });
    it('lowercases the host but preserves path case', () => {
        expect(canonicalRepoId('https://GitHub.COM/M-Weida/Pi-Config-Sync')).toBe('github.com/M-Weida/Pi-Config-Sync');
    });
    it('returns undefined for local specs and unknowns', () => {
        expect(canonicalRepoId('./repo')).toBeUndefined();
        expect(canonicalRepoId('link:repo')).toBeUndefined();
        expect(canonicalRepoId('npm:@m-weida/pi-config-sync')).toBeUndefined();
        expect(canonicalRepoId('')).toBeUndefined();
    });
});
describe('readInstalledPackage', () => {
    it('reads name, version and repository url', async () => {
        const dir = mkdtempSync(path.join(tmpdir(), 'pi-pkg-'));
        await atomicWriteJson(path.join(dir, 'package.json'), {
            name: '@m-weida/pi-config-sync',
            version: '0.1.0',
            repository: { type: 'git', url: 'https://github.com/m-weida/pi-config-sync.git' },
        });
        const pkg = await readInstalledPackage(dir);
        expect(pkg?.name).toBe('@m-weida/pi-config-sync');
        expect(pkg?.version).toBe('0.1.0');
        expect(pkg?.repositoryUrl).toBe('https://github.com/m-weida/pi-config-sync.git');
    });
    it('reads repository as a string', async () => {
        const dir = mkdtempSync(path.join(tmpdir(), 'pi-pkg-'));
        await atomicWriteJson(path.join(dir, 'package.json'), {
            name: 'x',
            version: '1.0.0',
            repository: 'https://github.com/m-weida/x.git',
        });
        const pkg = await readInstalledPackage(dir);
        expect(pkg?.repositoryUrl).toBe('https://github.com/m-weida/x.git');
    });
    it('returns undefined when package.json is missing', async () => {
        const dir = mkdtempSync(path.join(tmpdir(), 'pi-pkg-'));
        expect(await readInstalledPackage(dir)).toBeUndefined();
    });
});
describe('resolveSelfPackageRoot', () => {
    it('walks up to the directory containing package.json', () => {
        const root = mkdtempSync(path.join(tmpdir(), 'pi-self-'));
        fs.writeFileSync(path.join(root, 'package.json'), '{"name":"x"}');
        const nested = path.join(root, 'dist', 'src');
        fs.mkdirSync(nested, { recursive: true });
        const moduleFile = path.join(nested, "sync.js");
        const url = pathToFileURL(moduleFile).href;
        expect(resolveSelfPackageRoot(url)).toBe(root);
    });
});
describe('classifyInstallRoot', () => {
    it('classifies a local clone by its .git directory', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'pi-clone-'));
        fs.mkdirSync(path.join(root, '.git'));
        const c = await classifyInstallRoot(root);
        expect(c.hasGitDir).toBe(true);
        expect(c.kind).toBe('local');
    });
    it('classifies a pnpm store path as store', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'pi-store-'));
        const storeRoot = path.join(root, 'store', 'v11', 'links', '@scope', 'pkg');
        fs.mkdirSync(storeRoot, { recursive: true });
        const c = await classifyInstallRoot(storeRoot);
        expect(c.inStore).toBe(true);
        expect(c.kind).toBe('store');
        expect(c.hasGitDir).toBe(false);
    });
    it('classifies a plain install dir as unknown', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'pi-plain-'));
        const c = await classifyInstallRoot(root);
        expect(c.kind).toBe('unknown');
        expect(c.hasGitDir).toBe(false);
    });
});
describe('piExtensionClonePath', () => {
    it('derives <agentDir>/git/<host>/<owner>/<repo> from a git spec', () => {
        const agentDir = '/home/u/.pi/agent';
        expect(piExtensionClonePath(agentDir, 'git:https://github.com/m-weida/pi-config-sync.git')).toBe(path.join(agentDir, 'git', 'github.com', 'm-weida', 'pi-config-sync'));
    });
    it('returns undefined for local specs', () => {
        expect(piExtensionClonePath('/x', './repo')).toBeUndefined();
        expect(piExtensionClonePath('/x', 'link:repo')).toBeUndefined();
    });
});
describe('isPiExtensionCloneRoot', () => {
    const agentDir = '/home/u/.pi/agent';
    it('is true for a package root under <agentDir>/git/<id>', () => {
        expect(isPiExtensionCloneRoot(agentDir, path.join(agentDir, 'git', 'github.com', 'm-weida', 'pi-config-sync'))).toBe(true);
    });
    it('is false for a clone outside the pi extension clones dir', () => {
        expect(isPiExtensionCloneRoot(agentDir, '/tmp/clone/pi-config-sync')).toBe(false);
    });
    it('is false for the <agentDir>/git dir itself', () => {
        expect(isPiExtensionCloneRoot(agentDir, path.join(agentDir, 'git'))).toBe(false);
    });
    it('is false for an unrelated path that happens to share a prefix segment', () => {
        expect(isPiExtensionCloneRoot(agentDir, '/home/u/.pi/agent-github/other')).toBe(false);
    });
});
describe('normalizeInstallSpecs', () => {
    it('derives pnpm (no git:) and pi (git:) forms from an https URL', () => {
        const s = normalizeInstallSpecs('https://github.com/m-weida/pi-config-sync.git');
        expect(s.base).toBe('https://github.com/m-weida/pi-config-sync.git');
        expect(s.pnpm).toBe('https://github.com/m-weida/pi-config-sync.git');
        expect(s.pi).toBe('git:https://github.com/m-weida/pi-config-sync.git');
    });
    it('strips a leading git: prefix so it is idempotent', () => {
        const s = normalizeInstallSpecs('git:https://github.com/m-weida/pi-config-sync.git');
        expect(s.pnpm).toBe('https://github.com/m-weida/pi-config-sync.git');
        expect(s.pi).toBe('git:https://github.com/m-weida/pi-config-sync.git');
    });
    it('preserves ssh forms, adding git: for pi only', () => {
        const s = normalizeInstallSpecs('git@github.com:m-weida/pi-config-sync.git');
        expect(s.pnpm).toBe('git@github.com:m-weida/pi-config-sync.git');
        expect(s.pi).toBe('git:git@github.com:m-weida/pi-config-sync.git');
    });
    it('handles ssh:// form', () => {
        const s = normalizeInstallSpecs('ssh://git@github.com/m-weida/pi-config-sync.git');
        expect(s.pnpm).toBe('ssh://git@github.com/m-weida/pi-config-sync.git');
        expect(s.pi).toBe('git:ssh://git@github.com/m-weida/pi-config-sync.git');
    });
});
describe('resolveInstallUrl', () => {
    it('prefers the explicit override over the package repository.url', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'pi-url-'));
        await atomicWriteJson(path.join(root, 'package.json'), {
            name: 'x',
            version: '1.0.0',
            repository: { type: 'git', url: 'https://github.com/m-weida/own-repo.git' },
        });
        const url = await resolveInstallUrl('https://github.com/m-weida/override.git', root);
        expect(url).toBe('https://github.com/m-weida/override.git');
    });
    it('falls back to the package repository.url when no override is given', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'pi-url-'));
        await atomicWriteJson(path.join(root, 'package.json'), {
            name: 'x',
            version: '1.0.0',
            repository: { type: 'git', url: 'https://github.com/m-weida/own-repo.git' },
        });
        const url = await resolveInstallUrl(undefined, root);
        expect(url).toBe('https://github.com/m-weida/own-repo.git');
    });
    it('returns undefined when no override and no repository.url', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'pi-url-'));
        await atomicWriteJson(path.join(root, 'package.json'), { name: 'x', version: '1.0.0' });
        const url = await resolveInstallUrl(undefined, root);
        expect(url).toBeUndefined();
    });
    it('returns undefined when package.json is missing', async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'pi-url-'));
        const url = await resolveInstallUrl(undefined, root);
        expect(url).toBeUndefined();
    });
    it('trims whitespace from the override', async () => {
        const url = await resolveInstallUrl('  https://github.com/m-weida/x.git  ', '/nonexistent');
        expect(url).toBe('https://github.com/m-weida/x.git');
    });
});
// Keep ensureDir referenced for environments that tree-shake unused imports.
void ensureDir;
//# sourceMappingURL=install.test.js.map