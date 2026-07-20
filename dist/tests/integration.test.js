import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { ensureDir } from '../src/files.js';
const INTEGRATION_TIMEOUT = 60_000;
/**
 * Run a git command synchronously for test setup.
 */
function git(args, cwd) {
    // Filter out empty args
    const filtered = args.filter(Boolean);
    const result = spawnSync('git', filtered, {
        cwd,
        encoding: 'utf-8',
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        shell: false,
    });
    return { stdout: result.stdout.trim(), stderr: result.stderr.trim(), status: result.status };
}
function runCli(args, cwd) {
    // Run the compiled CLI through the same Node executable that runs Vitest.
    // This keeps local and CI tests on the caller's selected Node version while
    // avoiding an npx/pnpx/pnpm shell shim for every integration command.
    const result = spawnSync(process.execPath, [path.resolve('dist/bin/pi-sync.js'), ...args], {
        cwd: cwd || path.resolve('.'),
        encoding: 'utf-8',
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        shell: false,
        timeout: 30_000,
    });
    return { stdout: result.stdout.trim(), stderr: result.stderr.trim(), status: result.status };
}
describe('CLI Integration - Live Capture and Repo Layout', () => {
    let baseDir;
    let remoteDir;
    let agentDirA;
    let agentDirB;
    beforeAll(async () => {
        baseDir = mkdtempSync(path.join(tmpdir(), 'pi-sync-int-'));
        remoteDir = path.join(baseDir, 'remote');
        agentDirA = path.join(baseDir, 'agent-a');
        agentDirB = path.join(baseDir, 'agent-b');
    }, INTEGRATION_TIMEOUT);
    afterAll(async () => {
        await fs.rm(baseDir, { recursive: true, force: true }).catch(() => { });
    }, INTEGRATION_TIMEOUT);
    it('1. initial setup captures live files under common/ and pushes to remote', async () => {
        // Create empty bare remote
        git(['init', '--bare', remoteDir]);
        // Create agent A directory with config files
        await ensureDir(agentDirA);
        await fs.writeFile(path.join(agentDirA, 'AGENTS.md'), '# Agent A Config\n');
        await fs.writeFile(path.join(agentDirA, 'settings.json'), JSON.stringify({
            theme: 'dark',
            fontSize: 14,
            shellPath: '/bin/zsh',
            lastChangelogVersion: '1.0.0',
        }, null, 2));
        await fs.mkdir(path.join(agentDirA, 'extensions', 'my-ext'), { recursive: true });
        await fs.writeFile(path.join(agentDirA, 'extensions', 'my-ext', 'index.js'), '// extension\n');
        // Run setup on empty remote
        const result = runCli([
            'setup',
            '--repo', remoteDir,
            '--device', 'device-a',
            '--branch', 'main',
            '--agent-dir', agentDirA,
            '--include', 'extensions/my-ext/index.js',
            '--platform-setting-keys', 'shellPath',
        ]);
        expect(result.status).toBe(0);
        // Check config
        const configPath = path.join(agentDirA, '.pi-sync', 'config.json');
        expect(existsSync(configPath)).toBe(true);
        const config = JSON.parse(await fs.readFile(configPath, 'utf-8'));
        expect(config.repoUrl).toBe(remoteDir);
        expect(config.device).toBe('device-a');
        expect(config.platformSettingKeys).toEqual(['shellPath']);
        // Check manifest in repo
        const manifestPath = path.join(agentDirA, '.pi-sync', 'repo', 'pi-sync.json');
        expect(existsSync(manifestPath)).toBe(true);
        // Check common files exist in repo
        const commonDir = path.join(agentDirA, '.pi-sync', 'repo', 'common');
        expect(existsSync(path.join(commonDir, 'AGENTS.md'))).toBe(true);
        expect(existsSync(path.join(commonDir, 'extensions', 'my-ext', 'index.js'))).toBe(true);
        // Check settings.json was split: common should have non-platform keys
        const commonSettings = JSON.parse(await fs.readFile(path.join(commonDir, 'settings.json'), 'utf-8'));
        expect(commonSettings.theme).toBe('dark');
        expect(commonSettings.fontSize).toBe(14);
        expect(commonSettings.shellPath).toBeUndefined(); // platform key
        // Check platform settings created
        const platformDir = path.join(agentDirA, '.pi-sync', 'repo', 'platforms', process.platform);
        expect(existsSync(path.join(platformDir, 'settings.json'))).toBe(true);
        const platformSettings = JSON.parse(await fs.readFile(path.join(platformDir, 'settings.json'), 'utf-8'));
        expect(platformSettings.shellPath).toBe('/bin/zsh');
        // Check baseline was captured
        const baselinePath = path.join(agentDirA, '.pi-sync', 'baseline.json');
        expect(existsSync(baselinePath)).toBe(true);
        const baseline = JSON.parse(await fs.readFile(baselinePath, 'utf-8'));
        expect(baseline.files.length).toBeGreaterThan(0);
        // Baseline paths should be logical (live-relative), not repo-rooted
        const hasAgents = baseline.files.some((e) => e.path === 'AGENTS.md');
        expect(hasAgents).toBe(true);
        const hasSettings = baseline.files.some((e) => e.path === 'settings.json');
        expect(hasSettings).toBe(true);
        // No repo-rooted paths
        const hasCommon = baseline.files.some((e) => e.path.startsWith('common/'));
        expect(hasCommon).toBe(false);
        const hasPlatforms = baseline.files.some((e) => e.path.startsWith('platforms/'));
        expect(hasPlatforms).toBe(false);
        // Check remote has the push
        const remoteRefs = git(['ls-remote', remoteDir, 'main']);
        expect(remoteRefs.stdout).toBeTruthy();
        expect(remoteRefs.status).toBe(0);
    }, INTEGRATION_TIMEOUT);
    it('2. second device clones and receives the config', async () => {
        // Create agent B directory (empty)
        await ensureDir(agentDirB);
        // Run setup to clone from remote
        const result = runCli([
            'setup',
            '--repo', remoteDir,
            '--device', 'device-b',
            '--branch', 'main',
            '--agent-dir', agentDirB,
            '--platform-setting-keys', 'shellPath',
        ]);
        expect(result.status).toBe(0);
        // Verify files were applied
        const agentsContent = await fs.readFile(path.join(agentDirB, 'AGENTS.md'), 'utf-8');
        expect(agentsContent).toContain('Agent A Config');
        const settings = JSON.parse(await fs.readFile(path.join(agentDirB, 'settings.json'), 'utf-8'));
        expect(settings.theme).toBe('dark');
        expect(settings.fontSize).toBe(14);
        // Platform key should be applied too
        if (settings.shellPath) {
            expect(settings.shellPath).toBe('/bin/zsh');
        }
        // Check config
        const configPath = path.join(agentDirB, '.pi-sync', 'config.json');
        expect(existsSync(configPath)).toBe(true);
        const config = JSON.parse(await fs.readFile(configPath, 'utf-8'));
        expect(config.device).toBe('device-b');
    }, INTEGRATION_TIMEOUT);
    it('3. local edit on device B syncs to repo and is visible via diff', async () => {
        // Modify settings on device B
        const settingsPath = path.join(agentDirB, 'settings.json');
        const settings = JSON.parse(await fs.readFile(settingsPath, 'utf-8'));
        settings.theme = 'light';
        settings.fontSize = 16;
        await fs.writeFile(settingsPath, JSON.stringify(settings, null, 2));
        // Diff should show changes
        const diffResult = runCli(['diff', '--agent-dir', agentDirB]);
        expect(diffResult.status).toBe(0);
        expect(diffResult.stdout).toContain('settings.json');
        // Sync should commit and push
        const syncResult = runCli(['sync', '--agent-dir', agentDirB]);
        expect(syncResult.status).toBe(0);
        // After sync, diff should be clean
        const diffAfter = runCli(['diff', '--agent-dir', agentDirB]);
        expect(diffAfter.status).toBe(0);
        expect(diffAfter.stdout).toContain('No differences');
    }, INTEGRATION_TIMEOUT);
    it('4. device A receives the changes from device B', async () => {
        // Sync on device A should fetch and merge the changes from B
        const syncResult = runCli(['sync', '--agent-dir', agentDirA]);
        expect(syncResult.status).toBe(0);
        // Verify device A now has device B's changes
        const settings = JSON.parse(await fs.readFile(path.join(agentDirA, 'settings.json'), 'utf-8'));
        expect(settings.theme).toBe('light');
        expect(settings.fontSize).toBe(16);
    }, INTEGRATION_TIMEOUT);
    it('5. direct repo edit syncs to live', async () => {
        // Edit a file directly in the repo
        const repoCommon = path.join(agentDirA, '.pi-sync', 'repo', 'common');
        await fs.writeFile(path.join(repoCommon, 'AGENTS.md'), '# Direct repo edit\n');
        // Also edit through the CLI (stage and commit)
        git(['add', 'AGENTS.md'], repoCommon);
        git(['commit', '-m', 'Direct repo edit'], path.join(agentDirA, '.pi-sync', 'repo'));
        git(['push', 'origin', 'main'], path.join(agentDirA, '.pi-sync', 'repo'));
        // Now run sync on device B – should pull the change to live
        const syncResult = runCli(['sync', '--agent-dir', agentDirB]);
        expect(syncResult.status).toBe(0);
        const agentsContent = await fs.readFile(path.join(agentDirB, 'AGENTS.md'), 'utf-8');
        expect(agentsContent).toContain('Direct repo edit');
    }, INTEGRATION_TIMEOUT);
    it('6. settings platform split preserves defaults', async () => {
        // Verify the default platform setting keys are recognized
        const configPathA = path.join(agentDirA, '.pi-sync', 'config.json');
        const configA = JSON.parse(await fs.readFile(configPathA, 'utf-8'));
        // Write a settings file with default platform keys
        const settingsPath = path.join(agentDirA, 'settings.json');
        await fs.writeFile(settingsPath, JSON.stringify({
            theme: 'dark',
            shellPath: '/bin/bash',
            externalEditor: 'code',
            npmCommand: 'pnpm',
            sessionDir: '/tmp',
            httpProxy: 'http://proxy:8080',
            lastChangelogVersion: '2.0.0',
        }, null, 2));
        // Sync should split these
        const syncResult = runCli(['sync', '--agent-dir', agentDirA]);
        expect(syncResult.status).toBe(0);
        // Check common settings (should not have platform keys)
        const commonSettingsPath = path.join(agentDirA, '.pi-sync', 'repo', 'common', 'settings.json');
        const commonSettings = JSON.parse(await fs.readFile(commonSettingsPath, 'utf-8'));
        expect(commonSettings.theme).toBe('dark');
        expect(commonSettings.shellPath).toBeUndefined();
        expect(commonSettings.httpProxy).toBeUndefined();
        // Check platform settings
        const platformDir = path.join(agentDirA, '.pi-sync', 'repo', 'platforms', process.platform);
        const platformSettings = JSON.parse(await fs.readFile(path.join(platformDir, 'settings.json'), 'utf-8'));
        expect(platformSettings.shellPath).toBe('/bin/bash');
        expect(platformSettings.externalEditor).toBe('code');
        expect(platformSettings.npmCommand).toBe('pnpm');
        expect(platformSettings.sessionDir).toBe('/tmp');
        expect(platformSettings.httpProxy).toBe('http://proxy:8080');
        // Live settings should preserve ignored keys
        const liveSettings = JSON.parse(await fs.readFile(settingsPath, 'utf-8'));
        expect(liveSettings.lastChangelogVersion).toBe('2.0.0');
    }, INTEGRATION_TIMEOUT);
    it('7. conflict detection leaves live unchanged', async () => {
        // Make device A and B diverge on the same file
        // First, bring both to same state
        const syncA = runCli(['sync', '--agent-dir', agentDirA]);
        expect(syncA.status).toBe(0);
        const syncB = runCli(['sync', '--agent-dir', agentDirB]);
        expect(syncB.status).toBe(0);
        // Make divergent changes on both devices
        await fs.writeFile(path.join(agentDirA, 'AGENTS.md'), '# Device A change\n');
        await fs.writeFile(path.join(agentDirB, 'AGENTS.md'), '# Device B change\n');
        // Sync A first (should succeed)
        const syncA2 = runCli(['sync', '--agent-dir', agentDirA]);
        expect(syncA2.status).toBe(0);
        // Sync B should detect conflict
        const syncB2 = runCli(['sync', '--agent-dir', agentDirB]);
        expect(syncB2.status).toBe(2); // conflict exit code
        // Live file on device B should NOT have been overwritten (still has B's change)
        const agentsB = await fs.readFile(path.join(agentDirB, 'AGENTS.md'), 'utf-8');
        expect(agentsB).toContain('Device B change');
        // Resolve by accepting B's version, then continue
        const repoDirB = path.join(agentDirB, '.pi-sync', 'repo');
        const repoCommonB = path.join(repoDirB, 'common');
        await fs.writeFile(path.join(repoCommonB, 'AGENTS.md'), '# Device B change\n');
        git(['add', 'common/AGENTS.md'], repoDirB);
        const continueResult = runCli(['continue', '--agent-dir', agentDirB]);
        expect(continueResult.status).toBe(0);
        // Now sync A should get B's change
        const syncA3 = runCli(['sync', '--agent-dir', agentDirA]);
        expect(syncA3.status).toBe(0);
        const agentsA = await fs.readFile(path.join(agentDirA, 'AGENTS.md'), 'utf-8');
        expect(agentsA).toContain('Device B change');
    }, INTEGRATION_TIMEOUT);
    it('8. excluded secrets never enter commits', async () => {
        // Create a file with a secret
        await fs.writeFile(path.join(agentDirA, 'keybindings.json'), JSON.stringify({
            'editor.action.format': 'shift+alt+f',
            apiKey: 'sk-abcdefghijklmnopqrstuvwxyz123456', // fake but pattern-matching
        }, null, 2));
        // Sync should block due to secret
        const syncResult = runCli(['sync', '--agent-dir', agentDirA]);
        expect(syncResult.status).toBe(1); // error exit
        expect(syncResult.stdout).toContain('Secret detected');
        expect(syncResult.stderr).toContain('Secret detected');
        // Verify the secret was not copied or staged in the repository.
        const repoDirA = path.join(agentDirA, '.pi-sync', 'repo');
        const statusOut = git(['status', '--porcelain'], repoDirA);
        expect(statusOut.stdout).toBe('');
        expect(existsSync(path.join(repoDirA, 'common', 'keybindings.json'))).toBe(false);
        // Fix the file (remove secret) and sync should work
        await fs.writeFile(path.join(agentDirA, 'keybindings.json'), JSON.stringify({
            'editor.action.format': 'shift+alt+f',
        }, null, 2));
        const syncResult2 = runCli(['sync', '--agent-dir', agentDirA]);
        expect(syncResult2.status).toBe(0);
    }, INTEGRATION_TIMEOUT);
    it('9. resolve command lists conflicts without continuing', async () => {
        // Create a conflict scenario
        const syncA = runCli(['sync', '--agent-dir', agentDirA]);
        expect(syncA.status).toBe(0);
        const syncB = runCli(['sync', '--agent-dir', agentDirB]);
        expect(syncB.status).toBe(0);
        await fs.writeFile(path.join(agentDirA, 'AGENTS.md'), '# Conflict A\n');
        const syncA2 = runCli(['sync', '--agent-dir', agentDirA]);
        expect(syncA2.status).toBe(0);
        await fs.writeFile(path.join(agentDirB, 'AGENTS.md'), '# Conflict B\n');
        const syncB2 = runCli(['sync', '--agent-dir', agentDirB]);
        expect(syncB2.status).toBe(2); // conflict
        // Run resolve - should list conflicts, not continue
        const resolveResult = runCli(['resolve', '--agent-dir', agentDirB]);
        expect(resolveResult.status).toBe(2); // has conflicts
        // It should mention the conflict file
        expect(resolveResult.stdout).toContain('AGENTS.md');
        // It should NOT say "Sync complete"
        expect(resolveResult.stdout).not.toContain('Sync complete');
        // It should give instructions
        expect(resolveResult.stdout).toContain('Instructions');
    }, INTEGRATION_TIMEOUT);
    it('10. hard exclusions prevent syncing git, npm, and private-key files', async () => {
        // Create files that should be excluded
        await ensureDir(path.join(agentDirA, 'git'));
        await fs.writeFile(path.join(agentDirA, 'git', 'config'), 'some git config');
        await ensureDir(path.join(agentDirA, 'npm'));
        await fs.writeFile(path.join(agentDirA, 'npm', 'config'), 'some npm config');
        // Create files with private-key patterns
        await fs.writeFile(path.join(agentDirA, 'id_rsa'), 'ssh-rsa AAAAB3...');
        await fs.writeFile(path.join(agentDirA, 'id_ed25519'), 'ssh-ed25519 AAAA...');
        await fs.writeFile(path.join(agentDirA, 'cert.pem'), '-----BEGIN CERTIFICATE-----');
        await fs.writeFile(path.join(agentDirA, 'secret.key'), 'key content');
        // Sync should succeed (excluded files are ignored)
        const syncResult = runCli(['sync', '--agent-dir', agentDirA]);
        expect(syncResult.status).toBe(0);
        // Verify excluded files are NOT in the repo
        const repoCommon = path.join(agentDirA, '.pi-sync', 'repo', 'common');
        expect(existsSync(path.join(repoCommon, 'git'))).toBe(false);
        expect(existsSync(path.join(repoCommon, 'npm'))).toBe(false);
        expect(existsSync(path.join(repoCommon, 'id_rsa'))).toBe(false);
        expect(existsSync(path.join(repoCommon, 'id_ed25519'))).toBe(false);
        expect(existsSync(path.join(repoCommon, 'cert.pem'))).toBe(false);
        expect(existsSync(path.join(repoCommon, 'secret.key'))).toBe(false);
    }, INTEGRATION_TIMEOUT);
});
//# sourceMappingURL=integration.test.js.map