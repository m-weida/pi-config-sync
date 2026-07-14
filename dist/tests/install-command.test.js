import { describe, it, expect, beforeEach } from 'vitest';
import * as path from 'node:path';
import * as fsp from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { atomicWriteJson, ensureDir } from '../src/files.js';
import { setup, install } from '../src/sync.js';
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
/** A fake spawn that records calls and returns canned results. */
function makeFakeSpawn(results) {
    const calls = [];
    const spawnFn = async (cmd, args) => {
        calls.push({ cmd, args });
        const r = cmd === 'pnpm' ? results.pnpm : results.pi;
        return {
            ran: true,
            notFound: false,
            exitCode: 0,
            stdout: '',
            stderr: '',
            ...r,
        };
    };
    return { spawnFn, calls };
}
/** A "store install" package root (no .git) with a repository.url. */
async function makeStorePackageRoot(base) {
    const root = path.join(base, 'store', 'v11', 'links', '@m-weida', 'pi-config-sync', '0.1.0', 'h', 'node_modules', '@m-weida', 'pi-config-sync');
    await ensureDir(root);
    await atomicWriteJson(path.join(root, 'package.json'), {
        name: '@m-weida/pi-config-sync',
        version: '0.1.0',
        repository: { type: 'git', url: GIT_REMOTE },
    });
    return root;
}
/** Provide the pi extension clone so doctor's extension check passes. */
async function makeExtensionClone(agentDir) {
    const cloneDir = path.join(agentDir, 'git', 'github.com', 'm-weida', 'pi-config-sync');
    await ensureDir(path.join(cloneDir, '.git'));
    git(['init'], cloneDir);
    git(['remote', 'add', 'origin', GIT_REMOTE], cloneDir);
}
async function makeConfiguredAgentDir(base) {
    const remoteDir = path.join(base, 'remote.git');
    const agentDir = path.join(base, 'agent');
    git(['init', '--bare', remoteDir]);
    await ensureDir(agentDir);
    await atomicWriteJson(path.join(agentDir, 'settings.json'), {
        theme: 'dark',
        packages: [GIT_SPEC],
    });
    const opts = { agentDir, repoUrl: remoteDir, device: 'test-device', branch: 'main' };
    const result = await setup(opts);
    expect(result.success).toBe(true);
    return agentDir;
}
describe('install() orchestration', () => {
    let base;
    beforeEach(() => {
        base = mkdtempSync(path.join(tmpdir(), 'pi-install-'));
    });
    it('derives per-tool URL forms and runs pnpm then pi with the correct forms', async () => {
        const agentDir = await makeConfiguredAgentDir(base);
        await makeExtensionClone(agentDir);
        const storeRoot = await makeStorePackageRoot(base);
        const { spawnFn, calls } = makeFakeSpawn({ pnpm: { exitCode: 0 }, pi: { exitCode: 0 } });
        const result = await install({ agentDir, selfPackageRoot: storeRoot, spawnFn });
        expect(result.success).toBe(true);
        expect(result.repoUrl).toBe(GIT_REMOTE);
        // pnpm gets the plain https URL (no git: prefix) — the deviation #3 fix
        expect(result.specs.pnpm).toBe(GIT_REMOTE);
        expect(calls[0]).toEqual({ cmd: 'pnpm', args: ['add', '--global', GIT_REMOTE] });
        // pi gets the git: shorthand form
        expect(result.specs.pi).toBe(GIT_SPEC);
        expect(calls[1]).toEqual({ cmd: 'pi', args: ['install', GIT_SPEC] });
        // doctor ran clean
        expect(result.doctor.healthy).toBe(true);
    });
    it('respects --repo override over the package repository.url', async () => {
        const agentDir = await makeConfiguredAgentDir(base);
        await makeExtensionClone(agentDir);
        const storeRoot = await makeStorePackageRoot(base);
        const override = 'https://github.com/m-weida/other.git';
        const { spawnFn, calls } = makeFakeSpawn({});
        const result = await install({ agentDir, selfPackageRoot: storeRoot, installRepoUrl: override, spawnFn });
        expect(result.repoUrl).toBe(override);
        expect(result.specs.pnpm).toBe(override);
        expect(result.specs.pi).toBe(`git:${override}`);
        expect(calls[0].args).toContain(override);
        expect(calls[1].args).toContain(`git:${override}`);
    });
    it('fails when no Git URL is available anywhere', async () => {
        const agentDir = await makeConfiguredAgentDir(base);
        await makeExtensionClone(agentDir);
        // Clear the manifest's installUrl so there's no source of truth.
        const manifestFile = path.join(agentDir, '.pi-sync', 'repo', 'pi-sync.json');
        const manifest = JSON.parse(await fsp.readFile(manifestFile, 'utf-8'));
        delete manifest.installUrl;
        delete manifest.installVersion;
        await atomicWriteJson(manifestFile, manifest);
        // No selfPackageRoot with a package.json, no installRepoUrl, no manifest installUrl
        const result = await install({ agentDir, selfPackageRoot: path.join(base, 'nope') });
        expect(result.success).toBe(false);
        expect(result.errors.some((e) => e.includes('No Git URL'))).toBe(true);
    });
    it('errors when pnpm is not found on PATH', async () => {
        const agentDir = await makeConfiguredAgentDir(base);
        await makeExtensionClone(agentDir);
        const storeRoot = await makeStorePackageRoot(base);
        const { spawnFn } = makeFakeSpawn({ pnpm: { notFound: true, ran: false, exitCode: 1 } });
        const result = await install({ agentDir, selfPackageRoot: storeRoot, spawnFn });
        expect(result.success).toBe(false);
        expect(result.errors.some((e) => e.includes('pnpm was not found'))).toBe(true);
    });
    it('errors when pi is not found on PATH', async () => {
        const agentDir = await makeConfiguredAgentDir(base);
        await makeExtensionClone(agentDir);
        const storeRoot = await makeStorePackageRoot(base);
        const { spawnFn } = makeFakeSpawn({ pi: { notFound: true, ran: false, exitCode: 1 } });
        const result = await install({ agentDir, selfPackageRoot: storeRoot, spawnFn });
        expect(result.success).toBe(false);
        expect(result.errors.some((e) => e.includes('pi was not found'))).toBe(true);
    });
    it('errors when pnpm exits non-zero', async () => {
        const agentDir = await makeConfiguredAgentDir(base);
        await makeExtensionClone(agentDir);
        const storeRoot = await makeStorePackageRoot(base);
        const { spawnFn } = makeFakeSpawn({ pnpm: { exitCode: 1, stderr: 'network error' } });
        const result = await install({ agentDir, selfPackageRoot: storeRoot, spawnFn });
        expect(result.success).toBe(false);
        expect(result.errors.some((e) => e.includes('pnpm add --global failed') && e.includes('network error'))).toBe(true);
    });
    it('skips the pnpm step with skipPnpm', async () => {
        const agentDir = await makeConfiguredAgentDir(base);
        await makeExtensionClone(agentDir);
        const storeRoot = await makeStorePackageRoot(base);
        const { spawnFn, calls } = makeFakeSpawn({ pi: { exitCode: 0 } });
        const result = await install({ agentDir, selfPackageRoot: storeRoot, skipPnpm: true, spawnFn });
        expect(result.pnpm.ran).toBe(false);
        expect(calls.find((c) => c.cmd === 'pnpm')).toBeUndefined();
        expect(calls.find((c) => c.cmd === 'pi')).toBeDefined();
        expect(result.success).toBe(true);
    });
    it('skips the pi step with skipPi', async () => {
        const agentDir = await makeConfiguredAgentDir(base);
        await makeExtensionClone(agentDir);
        const storeRoot = await makeStorePackageRoot(base);
        const { spawnFn, calls } = makeFakeSpawn({ pnpm: { exitCode: 0 } });
        const result = await install({ agentDir, selfPackageRoot: storeRoot, skipPi: true, spawnFn });
        expect(result.pi.ran).toBe(false);
        expect(calls.find((c) => c.cmd === 'pi')).toBeUndefined();
        expect(result.success).toBe(true);
    });
    it('surfaces doctor errors even when both installs succeed', async () => {
        const agentDir = await makeConfiguredAgentDir(base);
        // No extension clone → doctor extension check warns; also plant a local packages path to error.
        const storeRoot = await makeStorePackageRoot(base);
        await atomicWriteJson(path.join(agentDir, 'settings.json'), {
            theme: 'dark',
            packages: ['..\\..\\pi-config-sync'], // deviation #1
        });
        const { spawnFn } = makeFakeSpawn({});
        const result = await install({ agentDir, selfPackageRoot: storeRoot, spawnFn });
        expect(result.success).toBe(false);
        expect(result.doctor.checks['packages']).toBe('error');
        expect(result.errors.some((e) => e.includes('local path'))).toBe(true);
    });
});
// Keep fsp referenced for environments that tree-shake unused imports.
void fsp;
//# sourceMappingURL=install-command.test.js.map