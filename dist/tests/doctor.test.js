import { describe, it, expect, beforeEach } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { atomicWriteJson, ensureDir, fileExists } from '../src/files.js';
import { doctor, setup } from '../src/sync.js';
const GIT_REMOTE = 'https://github.com/m-weida/pi-config-sync.git';
const GIT_SPEC = `git:${GIT_REMOTE}`;
function git(args, cwd) {
    const result = spawnSync('git', args.filter(Boolean), {
        cwd,
        encoding: 'utf-8',
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        shell: false,
    });
    return { stdout: result.stdout.trim(), status: result.status };
}
/** Create a synthetic "global store install" package root (no .git). */
async function makeStoreInstall(parent, version = '0.1.0') {
    const root = path.join(parent, 'store', 'v11', 'links', '@m-weida', 'pi-config-sync', version, 'hash', 'node_modules', '@m-weida', 'pi-config-sync');
    await ensureDir(root);
    await atomicWriteJson(path.join(root, 'package.json'), {
        name: '@m-weida/pi-config-sync',
        version,
        repository: { type: 'git', url: GIT_REMOTE },
    });
    return root;
}
/** Create a "local clone" package root (has .git). */
async function makeCloneInstall(parent) {
    const root = path.join(parent, 'clone', 'pi-config-sync');
    await ensureDir(root);
    await atomicWriteJson(path.join(root, 'package.json'), {
        name: '@m-weida/pi-config-sync',
        version: '0.1.0',
        repository: { type: 'git', url: GIT_REMOTE },
    });
    fs.mkdirSync(path.join(root, '.git'));
    return root;
}
/** Initialize a configured agent dir backed by a bare remote, ready for doctor. */
async function makeConfiguredAgentDir(base, packages) {
    const remoteDir = path.join(base, 'remote.git');
    const agentDir = path.join(base, 'agent');
    git(['init', '--bare', remoteDir]);
    await ensureDir(agentDir);
    // Live settings with the given packages.
    await atomicWriteJson(path.join(agentDir, 'settings.json'), {
        theme: 'dark',
        packages,
    });
    const opts = { agentDir, repoUrl: remoteDir, device: 'test-device', branch: 'main' };
    const result = await setup(opts);
    expect(result.success).toBe(true);
    const config = JSON.parse(await fsp.readFile(path.join(agentDir, '.pi-sync', 'config.json'), 'utf-8'));
    return { agentDir, config };
}
describe('doctor install-identity checks', () => {
    let base;
    beforeEach(() => {
        base = mkdtempSync(path.join(tmpdir(), 'pi-doc-'));
    });
    it('reports ok when packages is the shared Git URL and CLI runs from a store install', async () => {
        const { agentDir } = await makeConfiguredAgentDir(base, [GIT_SPEC]);
        const selfRoot = await makeStoreInstall(base);
        // Provide the pi extension clone so the extension check passes.
        const cloneDir = path.join(agentDir, 'git', 'github.com', 'm-weida', 'pi-config-sync');
        await ensureDir(path.join(cloneDir, '.git'));
        git(['init'], cloneDir);
        git(['remote', 'add', 'origin', GIT_REMOTE], cloneDir);
        const report = await doctor({ agentDir, selfPackageRoot: selfRoot });
        expect(report.checks['packages']).toBe('ok');
        expect(report.checks['cli-install']).toBe('ok');
        expect(report.checks['install-match']).toBe('ok');
        expect(report.checks['extension']).toBe('ok');
        expect(report.checks['platform-pollution']).toBe('ok');
        expect(report.healthy).toBe(true);
        expect(report.issues).toEqual([]);
    });
    it('errors when packages is a local/relative path', async () => {
        const { agentDir } = await makeConfiguredAgentDir(base, ['..\\..\\pi-config-sync']);
        const selfRoot = await makeStoreInstall(base);
        const report = await doctor({ agentDir, selfPackageRoot: selfRoot });
        expect(report.checks['packages']).toBe('error');
        expect(report.healthy).toBe(false);
        expect(report.issues.some((i) => i.includes('local path'))).toBe(true);
    });
    it('errors when packages is a link: spec', async () => {
        const { agentDir } = await makeConfiguredAgentDir(base, ['link:pi-config-sync']);
        const selfRoot = await makeStoreInstall(base);
        const report = await doctor({ agentDir, selfPackageRoot: selfRoot });
        expect(report.checks['packages']).toBe('error');
        expect(report.healthy).toBe(false);
    });
    it('warns when the CLI runs from a local clone (has .git)', async () => {
        const { agentDir } = await makeConfiguredAgentDir(base, [GIT_SPEC]);
        const selfRoot = await makeCloneInstall(base);
        const report = await doctor({ agentDir, selfPackageRoot: selfRoot });
        expect(report.checks['cli-install']).toBe('warn');
        // Local clone is advisory, not blocking.
        expect(report.healthy).toBe(true);
        expect(report.warnings.some((w) => w.includes('local clone'))).toBe(true);
    });
    it('does not warn when doctor runs via the pi extension clone (has .git, but under <agentDir>/git)', async () => {
        const { agentDir } = await makeConfiguredAgentDir(base, [GIT_SPEC]);
        // The extension clone pi creates via `pi install` lives under <agentDir>/git/<id>
        // and legitimately contains a .git directory.
        const cloneDir = path.join(agentDir, 'git', 'github.com', 'm-weida', 'pi-config-sync');
        await ensureDir(path.join(cloneDir, '.git'));
        git(['init'], cloneDir);
        git(['remote', 'add', 'origin', GIT_REMOTE], cloneDir);
        await atomicWriteJson(path.join(cloneDir, 'package.json'), {
            name: '@m-weida/pi-config-sync',
            version: '0.1.0',
            repository: { type: 'git', url: GIT_REMOTE },
        });
        const report = await doctor({ agentDir, selfPackageRoot: cloneDir });
        expect(report.checks['cli-install']).toBe('ok');
        expect(report.warnings.some((w) => w.includes('local clone'))).toBe(false);
        expect(report.healthy).toBe(true);
    });
    it('warns when the installed package repository differs from packages', async () => {
        const { agentDir } = await makeConfiguredAgentDir(base, [GIT_SPEC]);
        const selfRoot = path.join(base, 'other-store', 'node_modules', '@m-weida', 'pi-config-sync');
        await ensureDir(selfRoot);
        await atomicWriteJson(path.join(selfRoot, 'package.json'), {
            name: '@m-weida/pi-config-sync',
            version: '0.1.0',
            repository: { type: 'git', url: 'https://github.com/m-weida/some-other-repo.git' },
        });
        const report = await doctor({ agentDir, selfPackageRoot: selfRoot });
        expect(report.checks['install-match']).toBe('warn');
        expect(report.warnings.some((w) => w.includes('does not match'))).toBe(true);
    });
    it('warns when the pi extension is not installed for a declared package', async () => {
        const { agentDir } = await makeConfiguredAgentDir(base, [GIT_SPEC]);
        const selfRoot = await makeStoreInstall(base);
        // No <agentDir>/git/... clone created.
        const report = await doctor({ agentDir, selfPackageRoot: selfRoot });
        expect(report.checks['extension']).toBe('warn');
        expect(report.warnings.some((w) => w.includes('not installed'))).toBe(true);
    });
    it('warns when the pi extension clone tracks a different remote', async () => {
        const { agentDir } = await makeConfiguredAgentDir(base, [GIT_SPEC]);
        const selfRoot = await makeStoreInstall(base);
        const cloneDir = path.join(agentDir, 'git', 'github.com', 'm-weida', 'pi-config-sync');
        await ensureDir(path.join(cloneDir, '.git'));
        git(['init'], cloneDir);
        git(['remote', 'add', 'origin', 'https://github.com/m-weida/different-repo.git'], cloneDir);
        const report = await doctor({ agentDir, selfPackageRoot: selfRoot });
        expect(report.checks['extension']).toBe('warn');
        expect(report.warnings.some((w) => w.includes('tracks'))).toBe(true);
    });
    it('errors on foreign-platform settings pollution in the repo', async () => {
        const { agentDir, config } = await makeConfiguredAgentDir(base, [GIT_SPEC]);
        const selfRoot = await makeStoreInstall(base);
        // Create the extension clone so extension check is ok and not noisy.
        const cloneDir = path.join(agentDir, 'git', 'github.com', 'm-weida', 'pi-config-sync');
        await ensureDir(path.join(cloneDir, '.git'));
        git(['init'], cloneDir);
        git(['remote', 'add', 'origin', GIT_REMOTE], cloneDir);
        // Plant a foreign platform settings file in the sync repo.
        const foreignPlatform = process.platform === 'win32' ? 'darwin' : 'win32';
        const repoDir = path.join(agentDir, '.pi-sync', 'repo');
        const foreignDir = path.join(repoDir, 'platforms', foreignPlatform);
        await ensureDir(foreignDir);
        await atomicWriteJson(path.join(foreignDir, 'settings.json'), { packages: ['..\\..\\pi-config-sync'] });
        const report = await doctor({ agentDir, selfPackageRoot: selfRoot });
        expect(report.checks['platform-pollution']).toBe('error');
        expect(report.healthy).toBe(false);
        expect(report.issues.some((i) => i.includes(`platforms/${foreignPlatform}/settings.json`))).toBe(true);
        // sanity: the repo's own platform dir is not flagged
        void config;
    });
    it('does not flag the current platform dir as pollution', async () => {
        const { agentDir } = await makeConfiguredAgentDir(base, [GIT_SPEC]);
        const selfRoot = await makeStoreInstall(base);
        // setup() created platforms/<current>/settings.json because live settings had
        // no platform keys, so it may be absent; create an empty one to be safe.
        const curDir = path.join(agentDir, '.pi-sync', 'repo', 'platforms', process.platform);
        await ensureDir(curDir);
        await atomicWriteJson(path.join(curDir, 'settings.json'), {});
        const report = await doctor({ agentDir, selfPackageRoot: selfRoot });
        expect(report.checks['platform-pollution']).toBe('ok');
    });
    it('warns on install version mismatch against the repo manifest', async () => {
        const { agentDir } = await makeConfiguredAgentDir(base, [GIT_SPEC]);
        const selfRoot = await makeStoreInstall(base, '0.2.0');
        // Record an older version in the manifest.
        const manifestPath = path.join(agentDir, '.pi-sync', 'repo', 'pi-sync.json');
        expect(existsSync(manifestPath)).toBe(true);
        const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf-8'));
        manifest.installVersion = '0.1.0';
        await atomicWriteJson(manifestPath, manifest);
        const report = await doctor({ agentDir, selfPackageRoot: selfRoot });
        expect(report.checks['install-version']).toBe('warn');
        expect(report.warnings.some((w) => w.includes('0.2.0') && w.includes('0.1.0'))).toBe(true);
    });
    it('is ok when install version matches the manifest', async () => {
        const { agentDir } = await makeConfiguredAgentDir(base, [GIT_SPEC]);
        const selfRoot = await makeStoreInstall(base, '0.1.0');
        const manifestPath = path.join(agentDir, '.pi-sync', 'repo', 'pi-sync.json');
        const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf-8'));
        manifest.installVersion = '0.1.0';
        await atomicWriteJson(manifestPath, manifest);
        const report = await doctor({ agentDir, selfPackageRoot: selfRoot });
        expect(report.checks['install-version']).toBe('ok');
    });
});
// Keep fileExists referenced for environments that tree-shake unused imports.
void fileExists;
//# sourceMappingURL=doctor.test.js.map