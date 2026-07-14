import { describe, it, expect, beforeEach } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { atomicWriteJson, ensureDir, readJson } from '../src/files.js';
import { setup, sync, doctor, install } from '../src/sync.js';
import { MANIFEST_SCHEMA_VERSION, SYNC_CONFIG_VERSION } from '../src/types.js';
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
async function makeAgentDir(base, liveSettings) {
    const remoteDir = path.join(base, 'remote.git');
    const agentDir = path.join(base, 'agent');
    git(['init', '--bare', remoteDir]);
    await ensureDir(agentDir);
    await atomicWriteJson(path.join(agentDir, 'settings.json'), liveSettings);
    return agentDir;
}
async function makeStorePackageRoot(base, version = '0.1.0', repoUrl = GIT_REMOTE) {
    const root = path.join(base, 'store', 'v11', 'links', '@m-weida', 'pi-config-sync', version, 'h', 'node_modules', '@m-weida', 'pi-config-sync');
    await ensureDir(root);
    await atomicWriteJson(path.join(root, 'package.json'), {
        name: '@m-weida/pi-config-sync',
        version,
        repository: { type: 'git', url: repoUrl },
    });
    return root;
}
async function makeExtensionClone(agentDir) {
    const cloneDir = path.join(agentDir, 'git', 'github.com', 'm-weida', 'pi-config-sync');
    await ensureDir(path.join(cloneDir, '.git'));
    git(['init'], cloneDir);
    git(['remote', 'add', 'origin', GIT_REMOTE], cloneDir);
}
function fakeSpawn(results) {
    const calls = [];
    const spawnFn = async (cmd, args) => {
        calls.push({ cmd, args });
        const r = cmd === 'pnpm' ? results.pnpm : results.pi;
        return { ran: true, notFound: false, exitCode: 0, stdout: '', stderr: '', ...r };
    };
    return { spawnFn, calls };
}
describe('P4: manifest schema migration', () => {
    let base;
    beforeEach(() => {
        base = mkdtempSync(path.join(tmpdir(), 'pi-p4-'));
    });
    it('setup writes a manifest at the current schema version with install identity', async () => {
        const agentDir = await makeAgentDir(base, { theme: 'dark', packages: [GIT_SPEC] });
        const storeRoot = await makeStorePackageRoot(base);
        const opts = { agentDir, repoUrl: path.join(base, 'remote.git'), device: 'dev', branch: 'main', selfPackageRoot: storeRoot };
        const result = await setup(opts);
        expect(result.success).toBe(true);
        const manifest = JSON.parse(await fsp.readFile(path.join(agentDir, '.pi-sync', 'repo', 'pi-sync.json'), 'utf-8'));
        expect(manifest.schemaVersion).toBe(MANIFEST_SCHEMA_VERSION);
        expect(manifest.installUrl).toBe(GIT_REMOTE);
        expect(manifest.installVersion).toBe('0.1.0');
        expect(manifest.createdAt).toBeTruthy();
    });
    it('migrates a legacy v1 manifest (no schemaVersion) to the current schema on sync', async () => {
        const agentDir = await makeAgentDir(base, { theme: 'dark', packages: [GIT_SPEC] });
        const storeRoot = await makeStorePackageRoot(base);
        const opts = { agentDir, repoUrl: path.join(base, 'remote.git'), device: 'dev', branch: 'main', selfPackageRoot: storeRoot };
        await setup(opts);
        // Overwrite with a legacy manifest shape.
        const manifestFile = path.join(agentDir, '.pi-sync', 'repo', 'pi-sync.json');
        await atomicWriteJson(manifestFile, {
            version: 1,
            device: 'old-device',
            platform: 'darwin',
            createdAt: '2020-01-01T00:00:00.000Z',
        });
        await sync(opts);
        const manifest = JSON.parse(await fsp.readFile(manifestFile, 'utf-8'));
        expect(manifest.schemaVersion).toBe(MANIFEST_SCHEMA_VERSION);
        expect(manifest.version).toBeUndefined();
        // Preserved fields
        expect(manifest.createdAt).toBe('2020-01-01T00:00:00.000Z');
        // Enriched install identity
        expect(manifest.installUrl).toBe(GIT_REMOTE);
        expect(manifest.installVersion).toBe('0.1.0');
    });
    it('SyncConfig uses the current schema version', () => {
        expect(SYNC_CONFIG_VERSION).toBe(1);
    });
});
describe('P6: manifest as single source of truth', () => {
    let base;
    beforeEach(() => {
        base = mkdtempSync(path.join(tmpdir(), 'pi-p6-'));
    });
    it('install reads the canonical URL from the manifest when no --repo is given', async () => {
        const agentDir = await makeAgentDir(base, { theme: 'dark', packages: [GIT_SPEC] });
        await makeExtensionClone(agentDir);
        // A store install with NO repository.url — so the only source is the manifest.
        const storeRoot = path.join(base, 'bare-store', 'node_modules', '@m-weida', 'pi-config-sync');
        await ensureDir(storeRoot);
        await atomicWriteJson(path.join(storeRoot, 'package.json'), { name: '@m-weida/pi-config-sync', version: '0.1.0' });
        const opts = { agentDir, repoUrl: path.join(base, 'remote.git'), device: 'dev', branch: 'main', selfPackageRoot: storeRoot };
        await setup(opts);
        // setup enriched the manifest with installUrl from the package... but the bare store has no repository.url.
        // Plant the canonical installUrl in the manifest manually (as if another machine wrote it).
        const manifestFile = path.join(agentDir, '.pi-sync', 'repo', 'pi-sync.json');
        const manifest = JSON.parse(await fsp.readFile(manifestFile, 'utf-8'));
        manifest.installUrl = GIT_REMOTE;
        await atomicWriteJson(manifestFile, manifest);
        const { spawnFn, calls } = fakeSpawn({});
        const result = await install({ agentDir, selfPackageRoot: storeRoot, spawnFn });
        expect(result.success).toBe(true);
        expect(result.repoUrl).toBe(GIT_REMOTE);
        expect(calls[0].args).toContain(GIT_REMOTE);
        expect(calls[1].args).toContain(GIT_SPEC);
    });
    it('install --repo overrides the manifest installUrl', async () => {
        const agentDir = await makeAgentDir(base, { theme: 'dark', packages: [GIT_SPEC] });
        await makeExtensionClone(agentDir);
        const storeRoot = await makeStorePackageRoot(base);
        const opts = { agentDir, repoUrl: path.join(base, 'remote.git'), device: 'dev', branch: 'main', selfPackageRoot: storeRoot };
        await setup(opts);
        const override = 'https://github.com/m-weida/other.git';
        const { spawnFn, calls } = fakeSpawn({});
        const result = await install({ agentDir, selfPackageRoot: storeRoot, installRepoUrl: override, spawnFn });
        expect(result.repoUrl).toBe(override);
        expect(calls[0].args).toContain(override);
    });
    it('doctor warns when the installed version differs from the manifest', async () => {
        const agentDir = await makeAgentDir(base, { theme: 'dark', packages: [GIT_SPEC] });
        await makeExtensionClone(agentDir);
        const storeRoot = await makeStorePackageRoot(base, '0.2.0');
        const opts = { agentDir, repoUrl: path.join(base, 'remote.git'), device: 'dev', branch: 'main', selfPackageRoot: storeRoot };
        await setup(opts);
        // Manifest records 0.1.0; local install is 0.2.0.
        const manifestFile = path.join(agentDir, '.pi-sync', 'repo', 'pi-sync.json');
        const manifest = JSON.parse(await fsp.readFile(manifestFile, 'utf-8'));
        manifest.installVersion = '0.1.0';
        await atomicWriteJson(manifestFile, manifest);
        const report = await doctor(opts);
        expect(report.checks['install-version']).toBe('warn');
        expect(report.warnings.some((w) => w.includes('0.2.0') && w.includes('0.1.0'))).toBe(true);
    });
    it('doctor warns when the installed repo URL differs from the manifest installUrl', async () => {
        const agentDir = await makeAgentDir(base, { theme: 'dark', packages: [GIT_SPEC] });
        await makeExtensionClone(agentDir);
        const storeRoot = await makeStorePackageRoot(base, '0.1.0', 'https://github.com/m-weida/different.git');
        const opts = { agentDir, repoUrl: path.join(base, 'remote.git'), device: 'dev', branch: 'main', selfPackageRoot: storeRoot };
        await setup(opts);
        // Manifest records the canonical GIT_REMOTE; local install is from 'different.git'.
        const manifestFile = path.join(agentDir, '.pi-sync', 'repo', 'pi-sync.json');
        const manifest = JSON.parse(await fsp.readFile(manifestFile, 'utf-8'));
        manifest.installUrl = GIT_REMOTE;
        await atomicWriteJson(manifestFile, manifest);
        const report = await doctor(opts);
        expect(report.checks['manifest-url']).toBe('warn');
        expect(report.warnings.some((w) => w.includes('does not match the manifest installUrl'))).toBe(true);
    });
    it('doctor is ok when install matches the manifest', async () => {
        const agentDir = await makeAgentDir(base, { theme: 'dark', packages: [GIT_SPEC] });
        await makeExtensionClone(agentDir);
        const storeRoot = await makeStorePackageRoot(base, '0.1.0');
        const opts = { agentDir, repoUrl: path.join(base, 'remote.git'), device: 'dev', branch: 'main', selfPackageRoot: storeRoot };
        await setup(opts);
        const report = await doctor(opts);
        expect(report.checks['install-version']).toBe('ok');
        expect(report.checks['manifest-url']).toBe('ok');
    });
    it('sync enriches the manifest and commits it when install identity changes', async () => {
        const agentDir = await makeAgentDir(base, { theme: 'dark', packages: [GIT_SPEC] });
        const storeRoot = await makeStorePackageRoot(base, '0.1.0');
        const opts = { agentDir, repoUrl: path.join(base, 'remote.git'), device: 'dev', branch: 'main', selfPackageRoot: storeRoot };
        await setup(opts);
        // Bump the local install version.
        const storeRoot2 = await makeStorePackageRoot(base, '0.2.0', GIT_REMOTE);
        // Touch live settings to create a local change so sync commits.
        await atomicWriteJson(path.join(agentDir, 'settings.json'), { theme: 'light', packages: [GIT_SPEC] });
        await sync({ ...opts, selfPackageRoot: storeRoot2 });
        const manifest = JSON.parse(await fsp.readFile(path.join(agentDir, '.pi-sync', 'repo', 'pi-sync.json'), 'utf-8'));
        expect(manifest.installVersion).toBe('0.2.0');
        expect(manifest.installUrl).toBe(GIT_REMOTE);
    });
});
// Keep references for environments that tree-shake unused imports.
void fs;
void existsSync;
void readJson;
//# sourceMappingURL=manifest.test.js.map