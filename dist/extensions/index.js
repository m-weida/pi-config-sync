import { getAgentDir } from '@earendil-works/pi-coding-agent';
import { apply, continueSync, diff, doctor, fetchRemote, install, repoPath, setup, status, statusFingerprint, sync, } from '../src/sync.js';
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
// ── Status badge ──────────────────────────────────────────────────────────
//
// The badge is refreshed:
//   1. on session_start (forced),
//   2. after every state-changing /pi-sync command (forced),
//   3. on agent_settled (pi's idle point), but only when a cheap stat-only
//      fingerprint of the managed files/repo changed since the last full
//      status — no hashing or git subprocesses are spawned for the check.
// A short throttle backstops pathological event bursts.
const REFRESH_THROTTLE_MS = 15_000;
let lastFingerprint;
let lastRefreshAt = 0;
async function refreshStatus(ctx, force = false) {
    if (!ctx.hasUI)
        return;
    try {
        const now = Date.now();
        if (!force && now - lastRefreshAt < REFRESH_THROTTLE_MS)
            return;
        const fingerprint = await statusFingerprint(options());
        if (!force && fingerprint === lastFingerprint)
            return;
        // Cache even the unconfigured state so agent_settled does not repeatedly
        // invoke statusFingerprint/status() once the sync config is absent.
        lastFingerprint = fingerprint;
        lastRefreshAt = now;
        if (fingerprint === 'unconfigured') {
            ctx.ui.setStatus('pi-config-sync', undefined);
            return;
        }
        const result = await status(options());
        if (!result.configured) {
            ctx.ui.setStatus('pi-config-sync', undefined);
            return;
        }
        const color = result.status === 'conflict' ? 'error' : result.status === 'idle' ? 'success' : 'warning';
        ctx.ui.setStatus('pi-config-sync', ctx.ui.theme.fg(color, `pi-sync: ${result.status}`));
    }
    catch {
        // Best-effort: badge refresh failures must never propagate to event handlers.
    }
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
                ctx.ui.notify(`pi-sync: ${result.status}; local ${result.localChanges}; repo ${result.repoChanges}; conflicts ${result.conflictCount}; ahead ${result.ahead ?? 0}; behind ${result.behind ?? 0}`, result.status === 'conflict' ? 'error' : 'info');
                await refreshStatus(ctx, true);
                return;
            }
            if (action === 'diff' || action === 'resolve') {
                const result = await diff(options());
                const conflicts = result.filter((item) => item.change === 'conflict');
                ctx.ui.notify((action === 'resolve' ? conflicts : result).map((item) => `${item.change}: ${item.path}  [${item.direction}]`).join('\n') || 'No differences.', conflicts.length ? 'warning' : 'info');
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
                await refreshStatus(ctx, true);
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
            await refreshStatus(ctx, true);
            if (result.success && result.changes.length > 0) {
                await ctx.reload();
            }
        },
    });
    pi.on('session_start', async (_event, ctx) => {
        // The only place we touch the network: a fresh session (or /reload, which
        // re-emits session_start) fetches once so the badge can reflect pushes
        // from other devices. Best-effort — failures are ignored offline.
        if (ctx.hasUI) {
            await fetchRemote(options());
            await refreshStatus(ctx, true);
        }
    });
    pi.on('agent_settled', async (_event, ctx) => {
        await refreshStatus(ctx);
    });
}
//# sourceMappingURL=index.js.map