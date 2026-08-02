import { spawn } from 'node:child_process';
import { setup as syncSetup, status as syncStatus, diff as syncDiff, sync as syncDo, continueSync, doctor as syncDoctor, repoPath, apply as syncApply, install as syncInstall, resolveAgentDir, } from './sync.js';
import { mergeInProgress, unmergedPaths } from './git.js';
import { maybeSelfUpdate } from './update.js';
function parseArgs(argv) {
    const args = argv.slice(2); // skip node and script
    let command = 'sync'; // default
    const flags = {};
    const positional = [];
    let i = 0;
    // First non-flag argument is the command
    if (args.length > 0 && !args[0].startsWith('--')) {
        command = args[0];
        i = 1;
    }
    while (i < args.length) {
        const arg = args[i];
        if (arg === '--') {
            // rest are positional
            i++;
            while (i < args.length) {
                positional.push(args[i]);
                i++;
            }
            break;
        }
        if (arg.startsWith('--')) {
            const eqIdx = arg.indexOf('=');
            let key;
            let value;
            if (eqIdx !== -1) {
                key = arg.slice(2, eqIdx);
                value = arg.slice(eqIdx + 1);
            }
            else {
                key = arg.slice(2);
                // Check if next arg is a value (not starting with --)
                if (i + 1 < args.length && !args[i + 1].startsWith('--')) {
                    i++;
                    value = args[i];
                }
                else {
                    value = true; // boolean flag
                }
            }
            // Handle multiple values for --include
            if (key === 'include' || key === 'platform-setting-keys') {
                const existing = flags[key];
                if (Array.isArray(existing)) {
                    existing.push(value);
                }
                else if (existing !== undefined) {
                    flags[key] = [existing, value];
                }
                else {
                    flags[key] = [value];
                }
            }
            else {
                flags[key] = value;
            }
        }
        else {
            positional.push(arg);
        }
        i++;
    }
    return { command, flags, positional };
}
// ── Help text ───────────────────────────────────────────────────────────────
function printHelp() {
    console.log(`
pi-sync – Synchronize Pi configuration across machines.

USAGE:
  pi-sync <command> [flags]

COMMANDS:
  setup          Initialize or clone a sync configuration repository.
  status         Show current sync status.
  diff           Show changes between local, repo, and baseline.
  sync           Synchronize local and remote configurations (default).
  repo           Open the sync repository directory.
  resolve        List conflict paths and resolution instructions (read-only).
  continue       Continue after resolving merge conflicts (commits merge).
  doctor         Diagnose common issues.
  apply          Apply repo state to live directory (no fetch/push).

FLAGS:
  --repo <url>              Git repository URL (for setup); install source override for install.
  --device <name>           Device name.
  --branch <name>           Git branch (default: main).
  --agent-dir <path>        Pi agent directory.
  --include <path>          Additional file/dir to sync (repeatable).
  --platform-setting-keys <key>  Settings keys that are platform-specific (repeatable).
  --open                    Open the repo directory (for 'repo' command).
  --no-self-update          Skip the background CLI self-update check (env: PI_SYNC_NO_UPDATE=1).
  --help, -h                Show this help.

EXAMPLES:
  pi-sync setup --repo git@github.com:user/pi-config.git --device my-mac
  pi-sync status
  pi-sync
  pi-sync repo --open
  pi-sync doctor
  pi-sync install
`);
}
// ── Main CLI entry ──────────────────────────────────────────────────────────
export async function main() {
    const { command, flags } = parseArgs(process.argv);
    if (flags.help || flags.h || command === 'help') {
        printHelp();
        process.exit(0);
    }
    const agentDir = resolveAgentDir(flags['agent-dir']);
    // Self-update check: non-blocking, never throws. Runs before any command.
    await maybeSelfUpdate({ agentDir, disabled: flags['no-self-update'] === true });
    const options = {
        agentDir,
        repoUrl: flags.repo,
        device: flags.device,
        branch: flags.branch,
        includes: asStringArray(flags.include),
        platformSettingKeys: asStringArray(flags['platform-setting-keys']),
        installRepoUrl: flags['repo'],
        skipPnpm: flags['skip-pnpm'] === true,
        skipPi: flags['skip-pi'] === true,
    };
    switch (command) {
        case 'setup':
            await handleSetup(options);
            break;
        case 'status':
            await handleStatus(options);
            break;
        case 'diff':
            await handleDiff(options);
            break;
        case 'sync':
            await handleSync(options);
            break;
        case 'repo':
            await handleRepo(options, flags.open === true);
            break;
        case 'resolve':
            await handleResolve(options);
            break;
        case 'continue':
            await handleContinue(options);
            break;
        case 'doctor':
            await handleDoctor(options);
            break;
        case 'apply':
            await handleApply(options);
            break;
        case 'install':
            await handleInstall(options);
            break;
        default:
            console.error(`Unknown command: ${command}`);
            printHelp();
            process.exit(1);
    }
}
// ── Command handlers ────────────────────────────────────────────────────────
async function handleSetup(options) {
    const result = await syncSetup(options);
    if (result.success) {
        console.log(`✓ Sync setup complete (${result.initialized ? 'initialized' : 'configured'})`);
        console.log(`  Device: ${result.config.device}`);
        console.log(`  Branch: ${result.config.branch}`);
        if (result.config.repoUrl) {
            console.log(`  Repo:  ${result.config.repoUrl}`);
        }
    }
    else {
        console.error('✗ Setup failed:');
        for (const err of result.errors) {
            console.error(`  ${err}`);
        }
        process.exit(1);
    }
}
async function handleStatus(options) {
    const result = await syncStatus(options);
    if (!result.configured) {
        console.log('Not configured. Run `pi-sync setup` first.');
        process.exit(1);
        return;
    }
    console.log(`Status: ${result.status}`);
    console.log(`Device: ${result.config?.device ?? 'unknown'}`);
    console.log(`Branch: ${result.config?.branch ?? 'unknown'}`);
    if (result.config?.repoUrl) {
        console.log(`Repo:   ${result.config.repoUrl}`);
    }
    console.log(`Local changes: ${result.localChanges}`);
    console.log(`Repo changes:  ${result.repoChanges}`);
    console.log(`Conflicts:     ${result.conflictCount}`);
    if (result.lastSync) {
        console.log(`Last sync:     ${result.lastSync}`);
    }
    if (result.status === 'conflict') {
        process.exit(2);
    }
    else if (result.status === 'unconfigured') {
        process.exit(1);
    }
}
async function handleDiff(options) {
    const result = await syncDiff(options);
    if (result.length === 0) {
        console.log('No differences.');
        return;
    }
    for (const d of result) {
        const icon = d.change === 'conflict' ? '⚠' : d.change === 'add' ? '+' : d.change === 'remove' ? '-' : '~';
        console.log(`${icon} ${d.path}  ${d.change}  ${d.direction}`);
    }
    if (result.some((d) => d.change === 'conflict')) {
        process.exit(2);
    }
}
async function handleSync(options) {
    console.log('Syncing...');
    const result = await syncDo(options);
    printSyncResult(result);
    if (!result.success) {
        process.exit(result.status === 'conflict' ? 2 : 1);
    }
}
async function handleRepo(options, open) {
    const rp = repoPath(options);
    console.log(rp);
    if (open) {
        // Use `code` to open the directory
        const child = spawn('code', [rp], {
            stdio: 'inherit',
            shell: false,
            env: { ...process.env },
        });
        child.on('error', (err) => {
            console.error(`Failed to open VS Code: ${err.message}`);
            process.exit(1);
        });
    }
}
async function handleResolve(options) {
    // resolve is read-only: list conflict paths and instructions
    const repo = repoPath(options);
    const mip = await mergeInProgress(repo);
    if (!mip) {
        console.log('No merge in progress. Nothing to resolve.');
        return;
    }
    const unmerged = await unmergedPaths(repo);
    if (unmerged.length === 0) {
        console.log('All conflicts resolved. Run `pi-sync continue` to complete the merge.');
        return;
    }
    console.log('Conflicts to resolve:');
    for (const p of unmerged) {
        console.log(`  ⚠ ${p}`);
    }
    console.log('');
    console.log('Instructions:');
    console.log('  1. Edit each conflicted file to resolve differences.');
    console.log('  2. Stage resolved files: git add <file>');
    console.log('  3. Run `pi-sync continue` to commit the merge.');
    console.log('');
    console.log('Tip: Use `git mergetool` or edit files directly to resolve conflicts.');
    if (unmerged.length > 0) {
        process.exit(2);
    }
}
async function handleContinue(options) {
    const result = await continueSync(options);
    printSyncResult(result);
    if (!result.success) {
        process.exit(1);
    }
}
async function handleDoctor(options) {
    const result = await syncDoctor(options);
    if (result.healthy && result.warnings.length === 0) {
        console.log('✓ All checks passed.');
        return;
    }
    if (result.issues.length > 0) {
        console.log('Issues:');
        for (const issue of result.issues) {
            console.log(`  ✗ ${issue}`);
        }
    }
    if (result.warnings.length > 0) {
        console.log('Warnings:');
        for (const warning of result.warnings) {
            console.log(`  ⚠ ${warning}`);
        }
    }
    if (!result.healthy) {
        process.exit(1);
    }
}
async function handleApply(options) {
    console.log('Applying repo state to live directory...');
    const result = await syncApply(options);
    printSyncResult(result);
    if (!result.success) {
        process.exit(1);
    }
}
async function handleInstall(options) {
    console.log('Installing pi-config-sync from the canonical Git URL...');
    const result = await syncInstall(options);
    console.log(`  Source: ${result.repoUrl || '(none)'}`);
    if (result.specs.base) {
        console.log(`  pnpm:   ${result.specs.pnpm}`);
        console.log(`  pi:     ${result.specs.pi}`);
    }
    if (result.pnpm.ran) {
        const tag = result.pnpm.exitCode === 0 ? '✓' : '✗';
        console.log(`  ${tag} pnpm add --global (exit ${result.pnpm.exitCode})`);
    }
    if (result.pi.ran) {
        const tag = result.pi.exitCode === 0 ? '✓' : '✗';
        console.log(`  ${tag} pi install (exit ${result.pi.exitCode})`);
    }
    if (result.doctor.healthy && result.doctor.warnings.length === 0) {
        console.log('✓ Install verified — all doctor checks passed.');
    }
    else if (result.doctor.issues.length > 0) {
        console.log('Doctor issues:');
        for (const issue of result.doctor.issues)
            console.log(`  ✗ ${issue}`);
    }
    if (result.doctor.warnings.length > 0) {
        console.log('Doctor warnings:');
        for (const warning of result.doctor.warnings)
            console.log(`  ⚠ ${warning}`);
    }
    for (const err of result.errors) {
        if (!result.doctor.issues.includes(err))
            console.error(`  Error: ${err}`);
    }
    for (const warn of result.warnings) {
        if (!result.doctor.warnings.includes(warn))
            console.warn(`  Warning: ${warn}`);
    }
    if (!result.success) {
        process.exit(1);
    }
}
// ── Output helpers ──────────────────────────────────────────────────────────
function printSyncResult(result) {
    if (result.success) {
        console.log('✓ Sync complete.');
    }
    else {
        console.error('✗ Sync failed.');
    }
    if (result.changes.length > 0) {
        console.log('Changes:');
        for (const c of result.changes) {
            console.log(`  ${c.action === 'added' ? '+' : c.action === 'removed' ? '-' : c.action === 'conflict' ? '⚠' : '~'} ${c.path}`);
        }
    }
    for (const err of result.errors) {
        console.error(`  Error: ${err}`);
        console.log(`  Error: ${err}`);
    }
    for (const warn of result.warnings) {
        console.warn(`  Warning: ${warn}`);
    }
}
// ── Helpers ─────────────────────────────────────────────────────────────────
function asStringArray(val) {
    if (val === undefined || val === null)
        return undefined;
    if (Array.isArray(val))
        return val.map(String);
    return [String(val)];
}
//# sourceMappingURL=cli.js.map