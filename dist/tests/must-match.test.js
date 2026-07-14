import { describe, it, expect, beforeEach } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { atomicWriteJson, ensureDir, readJson } from '../src/files.js';
import { setup, sync, doctor } from '../src/sync.js';
import { MUST_MATCH_SETTING_KEYS } from '../src/types.js';
function git(args, cwd) {
    const result = spawnSync('git', args.filter(Boolean), {
        cwd,
        encoding: 'utf-8',
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        shell: false,
    });
    return { stdout: result.stdout.trim(), status: result.status };
}
const GIT_SPEC = 'git:https://github.com/m-weida/pi-config-sync.git';
async function makeAgentDir(base, liveSettings) {
    const remoteDir = path.join(base, 'remote.git');
    const agentDir = path.join(base, 'agent');
    git(['init', '--bare', remoteDir]);
    await ensureDir(agentDir);
    await atomicWriteJson(path.join(agentDir, 'settings.json'), liveSettings);
    return agentDir;
}
describe('P2: MUST_MATCH keys are never split per-platform', () => {
    let base;
    beforeEach(() => {
        base = mkdtempSync(path.join(tmpdir(), 'pi-mm-'));
    });
    it('packages always lands in common/settings.json, never in the platform file', async () => {
        const agentDir = await makeAgentDir(base, {
            theme: 'dark',
            packages: [GIT_SPEC],
            shellPath: '/bin/zsh', // a genuine platform key
        });
        const opts = { agentDir, repoUrl: path.join(base, 'remote.git'), device: 'dev', branch: 'main' };
        const result = await setup(opts);
        expect(result.success).toBe(true);
        const common = JSON.parse(await fs.readFile(path.join(agentDir, '.pi-sync', 'repo', 'common', 'settings.json'), 'utf-8'));
        expect(common.packages).toEqual([GIT_SPEC]);
        expect(common.theme).toBe('dark');
        // packages must NOT be in the platform file
        const platformFile = path.join(agentDir, '.pi-sync', 'repo', 'platforms', process.platform, 'settings.json');
        if (existsSync(platformFile)) {
            const ps = JSON.parse(await fs.readFile(platformFile, 'utf-8'));
            expect(ps.packages).toBeUndefined();
            expect(ps.shellPath).toBe('/bin/zsh'); // genuine platform key stays
        }
    });
    it('setup drops a MUST_MATCH key passed via --platform-setting-keys', async () => {
        const agentDir = await makeAgentDir(base, { theme: 'dark', packages: [GIT_SPEC] });
        const opts = {
            agentDir,
            repoUrl: path.join(base, 'remote.git'),
            device: 'dev',
            branch: 'main',
            platformSettingKeys: ['packages', 'shellPath'], // packages must be rejected
        };
        const result = await setup(opts);
        expect(result.success).toBe(true);
        expect(result.config.platformSettingKeys).not.toContain('packages');
        expect(result.config.platformSettingKeys).toContain('shellPath');
    });
    it('self-heals: a legacy packages in a platform file is scrubbed on sync', async () => {
        const agentDir = await makeAgentDir(base, { theme: 'dark', packages: [GIT_SPEC] });
        const opts = { agentDir, repoUrl: path.join(base, 'remote.git'), device: 'dev', branch: 'main' };
        await setup(opts);
        // Plant a legacy `packages` in the current platform file (pre-P2 state).
        const platformFile = path.join(agentDir, '.pi-sync', 'repo', 'platforms', process.platform, 'settings.json');
        await ensureDir(path.dirname(platformFile));
        await atomicWriteJson(platformFile, { packages: ['..\\..\\pi-config-sync'], shellPath: '/bin/zsh' });
        // Touch live settings to create a local change so sync runs the splitter.
        await atomicWriteJson(path.join(agentDir, 'settings.json'), { theme: 'light', packages: [GIT_SPEC] });
        await sync(opts);
        // The platform file must no longer contain packages.
        if (existsSync(platformFile)) {
            const ps = JSON.parse(await fs.readFile(platformFile, 'utf-8'));
            expect(ps.packages).toBeUndefined();
        }
        // common must carry the canonical packages value.
        const common = JSON.parse(await fs.readFile(path.join(agentDir, '.pi-sync', 'repo', 'common', 'settings.json'), 'utf-8'));
        expect(common.packages).toEqual([GIT_SPEC]);
    });
    it('doctor errors when a MUST_MATCH key lingers in any platform file', async () => {
        const agentDir = await makeAgentDir(base, { theme: 'dark', packages: [GIT_SPEC] });
        const opts = { agentDir, repoUrl: path.join(base, 'remote.git'), device: 'dev', branch: 'main' };
        await setup(opts);
        // Plant a legacy packages in the current platform file.
        const platformFile = path.join(agentDir, '.pi-sync', 'repo', 'platforms', process.platform, 'settings.json');
        await ensureDir(path.dirname(platformFile));
        await atomicWriteJson(platformFile, { packages: [GIT_SPEC] });
        const report = await doctor(opts);
        expect(report.checks['must-match']).toBe('error');
        expect(report.healthy).toBe(false);
        expect(report.issues.some((i) => i.includes('`packages`') && i.includes('platforms/'))).toBe(true);
    });
    it('doctor is ok when no MUST_MATCH key is in any platform file', async () => {
        const agentDir = await makeAgentDir(base, { theme: 'dark', packages: [GIT_SPEC], shellPath: '/bin/zsh' });
        const opts = { agentDir, repoUrl: path.join(base, 'remote.git'), device: 'dev', branch: 'main' };
        await setup(opts);
        const report = await doctor(opts);
        expect(report.checks['must-match']).toBe('ok');
    });
});
describe('P3: platform settings only ever written to the current platform dir', () => {
    let base;
    beforeEach(() => {
        base = mkdtempSync(path.join(tmpdir(), 'pi-p3-'));
    });
    it('setup never creates a foreign platform directory', async () => {
        const agentDir = await makeAgentDir(base, {
            theme: 'dark',
            packages: [GIT_SPEC],
            shellPath: '/bin/zsh',
        });
        const opts = { agentDir, repoUrl: path.join(base, 'remote.git'), device: 'dev', branch: 'main' };
        await setup(opts);
        const platformsRoot = path.join(agentDir, '.pi-sync', 'repo', 'platforms');
        if (existsSync(platformsRoot)) {
            const entries = await fs.readdir(platformsRoot, { withFileTypes: true });
            for (const entry of entries) {
                if (!entry.isDirectory())
                    continue;
                // The only platform dir present must be the current platform.
                expect(entry.name).toBe(process.platform);
            }
        }
    });
    it('sync never creates a foreign platform directory', async () => {
        const agentDir = await makeAgentDir(base, {
            theme: 'dark',
            packages: [GIT_SPEC],
            shellPath: '/bin/zsh',
        });
        const opts = { agentDir, repoUrl: path.join(base, 'remote.git'), device: 'dev', branch: 'main' };
        await setup(opts);
        // Change a platform key and sync.
        await atomicWriteJson(path.join(agentDir, 'settings.json'), {
            theme: 'dark',
            packages: [GIT_SPEC],
            shellPath: '/bin/bash',
        });
        await sync(opts);
        const platformsRoot = path.join(agentDir, '.pi-sync', 'repo', 'platforms');
        const entries = await fs.readdir(platformsRoot, { withFileTypes: true });
        for (const entry of entries) {
            if (!entry.isDirectory())
                continue;
            expect(entry.name).toBe(process.platform);
        }
    });
    it('MUST_MATCH_SETTING_KEYS includes packages', () => {
        expect(MUST_MATCH_SETTING_KEYS.has('packages')).toBe(true);
    });
});
// Keep readJson referenced for environments that tree-shake unused imports.
void readJson;
//# sourceMappingURL=must-match.test.js.map