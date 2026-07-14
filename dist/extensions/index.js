import { getAgentDir } from '@earendil-works/pi-coding-agent';
import { apply, continueSync, diff, doctor, install, repoPath, setup, status, sync, } from '../src/sync.js';
function options() {
    return { agentDir: getAgentDir() };
}
function showResult(ctx, result) {
    const detail = [
        ...result.changes.map((change) => `${change.action}: ${change.path}`),
        ...result.warnings.map((warning) => `warning: ${warning}`),
        ...result.errors.map((error) => `error: ${error}`),
    ].join('\n');
    ctx.ui.notify(detail || (result.success ? 'Pi configuration is synchronized.' : 'Synchronization failed.'), result.success ? 'info' : 'error');
}
async function runSetup(ctx, args) {
    const parts = args.trim().split(/\s+/).filter(Boolean);
    let repoUrl = parts[0];
    if (!repoUrl && ctx.hasUI)
        repoUrl = await ctx.ui.input('Private config repository', 'https://github.com/user/private-pi-config.git');
    if (!repoUrl) {
        ctx.ui.notify('Usage: /pi-sync setup <private-repository-url> [device-name]', 'warning');
        return;
    }
    let device = parts[1];
    if (!device && ctx.hasUI)
        device = await ctx.ui.input('Device name', process.env.COMPUTERNAME || process.env.HOSTNAME || 'my-device');
    const result = await setup({ ...options(), repoUrl, device });
    if (result.success) {
        ctx.ui.notify(`Configured ${result.config.device} with ${result.config.repoUrl}`, 'info');
        await ctx.reload();
        return;
    }
    ctx.ui.notify(result.errors.join('\n'), 'error');
}
export default function piConfigSync(pi) {
    pi.registerCommand('pi-sync', {
        description: 'Synchronize the global Pi setup through a private Git repository',
        handler: async (rawArgs, ctx) => {
            const [rawAction, ...rest] = rawArgs.trim().split(/\s+/).filter(Boolean);
            const action = (rawAction || 'sync');
            if (action === 'setup')
                return runSetup(ctx, rest.join(' '));
            if (action === 'repo') {
                ctx.ui.notify(repoPath(options()), 'info');
                return;
            }
            if (action === 'status') {
                const result = await status(options());
                ctx.ui.notify(`pi-sync: ${result.status}; local ${result.localChanges}; repo ${result.repoChanges}; conflicts ${result.conflictCount}`, result.status === 'conflict' ? 'error' : 'info');
                return;
            }
            if (action === 'diff' || action === 'resolve') {
                const result = await diff(options());
                const conflicts = result.filter((item) => item.action === 'conflict');
                ctx.ui.notify((action === 'resolve' ? conflicts : result).map((item) => `${item.action}: ${item.path}`).join('\n') || 'No differences.', conflicts.length ? 'warning' : 'info');
                return;
            }
            if (action === 'doctor') {
                const result = await doctor(options());
                const lines = [
                    ...result.issues.map((issue) => `✗ ${issue}`),
                    ...result.warnings.map((warning) => `⚠ ${warning}`),
                ];
                const level = !result.healthy ? 'error' : result.warnings.length > 0 ? 'warning' : 'info';
                ctx.ui.notify(lines.length ? lines.join('\n') : 'All pi-sync checks passed.', level);
                return;
            }
            if (action === 'install') {
                const [repoFlag, ...rest2] = rest;
                const installRepoUrl = repoFlag === '--repo' && rest2[0] ? rest2[0] : repoFlag || undefined;
                const result = await install({ ...options(), installRepoUrl });
                const lines = [
                    `Source: ${result.repoUrl || '(none)'}`,
                    ...(result.pnpm.ran ? [`pnpm add --global → exit ${result.pnpm.exitCode}`] : []),
                    ...(result.pi.ran ? [`pi install → exit ${result.pi.exitCode}`] : []),
                    ...result.errors.map((error) => `✗ ${error}`),
                    ...result.warnings.map((warning) => `⚠ ${warning}`),
                ];
                ctx.ui.notify(lines.join('\n'), result.success ? 'info' : 'error');
                if (result.success)
                    await ctx.reload();
                return;
            }
            const result = action === 'continue'
                ? await continueSync(options())
                : action === 'apply'
                    ? await apply(options())
                    : await sync(options());
            showResult(ctx, result);
            if (result.success && result.changes.length > 0) {
                await ctx.reload();
            }
        },
    });
    pi.on('session_start', async (_event, ctx) => {
        const result = await status(options());
        if (!result.configured)
            return;
        const color = result.status === 'conflict' ? 'error' : result.status === 'idle' ? 'success' : 'warning';
        ctx.ui.setStatus('pi-config-sync', ctx.ui.theme.fg(color, `pi-sync: ${result.status}`));
    });
}
//# sourceMappingURL=index.js.map