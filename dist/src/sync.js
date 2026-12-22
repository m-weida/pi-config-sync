import * as path from 'node:path';
import * as fsp from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { walk, sha256, snapshot, atomicWriteJson, scanSecretsMulti, ensureDir, fileExists, copyFileAtomic, readJson, assertInside, isExcluded, refersToExcluded, } from './files.js';
import { acquireLock } from './lock.js';
import * as git from './git.js';
import { isLocalPackageSpec, canonicalRepoId, readInstalledPackage, classifyInstallRoot, isPiExtensionCloneRoot, piExtensionClonePath, defaultSelfPackageRoot, normalizeInstallSpecs, resolveInstallUrl, spawnCommand, } from './install.js';
import { MANAGED_ROOT_FILES, MANAGED_DIRS, IGNORED_SETTING_KEYS, DEFAULT_PLATFORM_SETTING_KEYS, MUST_MATCH_SETTING_KEYS, SYNC_CONFIG_VERSION, MANIFEST_SCHEMA_VERSION, } from './types.js';
// ── Path helpers ────────────────────────────────────────────────────────────
function syncDir(agentDir) {
    return path.join(agentDir, '.pi-sync');
}
function configPath(agentDir) {
    return path.join(syncDir(agentDir), 'config.json');
}
function repoDir(agentDir) {
    return path.join(syncDir(agentDir), 'repo');
}
function baselinePath(agentDir) {
    return path.join(syncDir(agentDir), 'baseline.json');
}
function lockFilePath(agentDir) {
    return path.join(syncDir(agentDir), 'sync.lock');
}
function backupsDir(agentDir) {
    return path.join(syncDir(agentDir), 'backups');
}
function manifestPath(agentDir) {
    return path.join(repoDir(agentDir), 'pi-sync.json');
}
function commonDir(agentDir) {
    return path.join(repoDir(agentDir), 'common');
}
function platformSettingsDir(agentDir) {
    return path.join(repoDir(agentDir), 'platforms', process.platform);
}
function platformSettingsPath(agentDir) {
    return path.join(platformSettingsDir(agentDir), 'settings.json');
}
// ── Config resolution ───────────────────────────────────────────────────────
export function resolveAgentDir(agentDir) {
    if (agentDir)
        return path.resolve(agentDir);
    const envDir = process.env.PI_CODING_AGENT_DIR;
    if (envDir)
        return path.resolve(envDir);
    return path.join(process.env.HOME || process.env.USERPROFILE || '~', '.pi', 'agent');
}
// ── repoPath export ─────────────────────────────────────────────────────────
export function repoPath(options) {
    return repoDir(resolveAgentDir(options.agentDir));
}
// ── Install ─────────────────────────────────────────────────────────────────
/**
 * Install/repair the package from the canonical Git URL.
 *
 * Derives the correct per-tool URL form from a single source (an explicit
 * `--repo` override or the package's own `repository.url`), then runs the two
 * install commands that previously had to be hand-matched:
 *
 *   1. `pnpm add --global <https-url>`  — installs/updates the `pi-sync` CLI
 *   2. `pi install git:<https-url>`     — installs/updates the pi extension
 *
 * This is the fix for the recurring deviation where the documented
 * `pnpm add --global git:https://…` fails on macOS/Linux (pnpm rejects the
 * `git:` protocol prefix that is pi's spec shorthand). After both steps, the
 * P0 install-identity `doctor` checks are run; a non-healthy result fails.
 *
 * `spawnFn` is injectable for testing.
 */
export async function install(options) {
    const agentDir = resolveAgentDir(options.agentDir);
    const errors = [];
    const warnings = [];
    // Source-of-truth precedence for the install URL (P6):
    //   1. explicit --repo override
    //   2. the repo manifest's installUrl (synced to all machines)
    //   3. the running package's own repository.url
    let manifestUrl;
    const manifest = await readJson(manifestPath(agentDir));
    if (manifest?.installUrl)
        manifestUrl = manifest.installUrl;
    const repoUrl = await resolveInstallUrl(options.installRepoUrl ?? manifestUrl, options.selfPackageRoot);
    if (!repoUrl) {
        return {
            success: false,
            repoUrl: '',
            specs: { base: '', pnpm: '', pi: '' },
            pnpm: { ran: false, notFound: false, exitCode: 1, stdout: '', stderr: '' },
            pi: { ran: false, notFound: false, exitCode: 1, stdout: '', stderr: '' },
            doctor: { healthy: false, issues: [], warnings: [], checks: {} },
            errors: ['No Git URL available. Pass --repo <url> or run from a package with a repository.url.'],
            warnings,
        };
    }
    const specs = normalizeInstallSpecs(repoUrl);
    const spawn = options.spawnFn ?? ((cmd, args) => spawnCommand(cmd, args, { timeout: 120_000 }));
    // 1. pnpm add --global <https-url>
    let pnpmResult;
    if (options.skipPnpm) {
        pnpmResult = { ran: false, notFound: false, exitCode: 0, stdout: '', stderr: '' };
    }
    else {
        pnpmResult = await spawn('pnpm', ['add', '--global', specs.pnpm]);
        if (pnpmResult.notFound) {
            errors.push('pnpm was not found on PATH. Install pnpm first (https://pnpm.io).');
        }
        else if (pnpmResult.exitCode !== 0) {
            errors.push(`pnpm add --global failed (exit ${pnpmResult.exitCode}): ${(pnpmResult.stderr || pnpmResult.stdout).trim()}`);
        }
    }
    // 2. pi install git:<https-url>
    let piResult;
    if (options.skipPi) {
        piResult = { ran: false, notFound: false, exitCode: 0, stdout: '', stderr: '' };
    }
    else {
        piResult = await spawn('pi', ['install', specs.pi]);
        if (piResult.notFound) {
            errors.push('pi was not found on PATH. Install pi (the coding agent) first.');
        }
        else if (piResult.exitCode !== 0) {
            errors.push(`pi install failed (exit ${piResult.exitCode}): ${(piResult.stderr || piResult.stdout).trim()}`);
        }
    }
    // 3. Doctor (install-identity verification)
    const doctorReport = await doctor({ ...options, agentDir });
    for (const issue of doctorReport.issues)
        errors.push(issue);
    for (const warning of doctorReport.warnings)
        warnings.push(warning);
    const success = errors.length === 0;
    return { success, repoUrl, specs, pnpm: pnpmResult, pi: piResult, doctor: doctorReport, errors, warnings };
}
// ── Logical path <-> repo path translation ──────────────────────────────────
/**
 * Translate a logical path (relative to agentDir) to the corresponding repo path.
 * Non-settings files live under common/. settings.json is composed from two files.
 */
function logicalToRepoPath(agentDir, logicalPath) {
    if (logicalPath === 'settings.json') {
        // settings.json is composed; for individual file ops we use common/settings.json
        return path.join(commonDir(agentDir), 'settings.json');
    }
    return path.join(commonDir(agentDir), logicalPath);
}
/**
 * Get all logical paths present in the repo (common/ + platform/).
 */
async function getRepoLogicalPaths(agentDir) {
    const paths = new Set();
    // Files under common/
    const common = commonDir(agentDir);
    if (await fileExists(common)) {
        const entries = await walk(common);
        for (const entry of entries) {
            paths.add(entry.relativePath.replace(/\\/g, '/'));
        }
    }
    // settings.json is always implicitly present if either common or platform settings exist
    const commonSettingsPath = path.join(common, 'settings.json');
    const platformSettings = platformSettingsPath(agentDir);
    if (paths.has('settings.json') || await fileExists(platformSettings)) {
        paths.add('settings.json');
    }
    return paths;
}
/**
 * Compute the hash of the repo-side version of a logical path.
 * For settings.json, this is the hash of the merged common + platform settings.
 * For all other files, it's the hash of the file under common/.
 */
async function repoHashForLogical(agentDir, logicalPath) {
    if (logicalPath === 'settings.json') {
        // Compute merged settings from repo (common + platform), excluding ignored keys.
        const commonSettings = await readJson(path.join(commonDir(agentDir), 'settings.json'));
        const platformSettings = await readJson(platformSettingsPath(agentDir));
        if (!commonSettings && !platformSettings)
            return undefined;
        const merged = stripIgnored(deepMerge(commonSettings || {}, platformSettings || {}));
        const content = JSON.stringify(merged, null, 2) + '\n';
        const { createHash } = await import('node:crypto');
        const hash = createHash('sha256');
        hash.update(content);
        return hash.digest('hex');
    }
    const rp = logicalToRepoPath(agentDir, logicalPath);
    if (await fileExists(rp)) {
        return sha256(rp);
    }
    return undefined;
}
// ── Setup ───────────────────────────────────────────────────────────────────
export async function setup(options) {
    const agentDir = resolveAgentDir(options.agentDir);
    const config = {
        version: SYNC_CONFIG_VERSION,
        repoUrl: options.repoUrl || '',
        branch: options.branch || 'main',
        device: options.device || requireDeviceName(),
        platform: process.platform,
        includes: normalizeIncludes(options.includes || [], agentDir),
        platformSettingKeys: normalizePlatformSettingKeys(options.platformSettingKeys),
    };
    const excluded = config.includes.filter((include) => refersToExcluded(agentDir, include));
    if (excluded.length > 0) {
        return {
            success: false,
            initialized: false,
            config,
            errors: excluded.map((include) => `Cannot include ${include}: it refers to credentials, sessions, private keys or caches, which are never synced. ` +
                'Remove this --include and run setup again.'),
        };
    }
    await ensureDir(syncDir(agentDir));
    await ensureDir(backupsDir(agentDir));
    const repo = repoDir(agentDir);
    const repoExists = await fileExists(path.join(repo, '.git'));
    if (!repoExists) {
        // No repo yet – either clone or init
        if (config.repoUrl) {
            try {
                await git.clone(config.repoUrl, repo, config.branch);
            }
            catch (err) {
                const errMsg = err instanceof Error ? err.message : String(err);
                // Clone failure: only proceed if the remote is demonstrably empty
                // (GitHub new repo, bare repo with no commits)
                // Try a shallow ls-remote to check emptiness
                const lsRemote = await git.git(['ls-remote', config.repoUrl, 'HEAD'], {
                    cwd: agentDir,
                    env: { GIT_TERMINAL_PROMPT: '0' },
                });
                // ls-remote with no output means empty remote
                if (lsRemote.stdout.trim().length > 0) {
                    return {
                        success: false,
                        initialized: false,
                        config,
                        errors: [`Clone failed: ${errMsg}. The remote is not empty – cannot initialize.`],
                    };
                }
                // Empty remote: init local, add origin, capture files
                const blocked = await commitInitialCapture(agentDir, config, options.selfPackageRoot, async () => {
                    await git.init(repo);
                    await git.switchNewBranch(repo, config.branch);
                    await git.addRemote(repo, 'origin', config.repoUrl);
                });
                if (blocked.length > 0)
                    return { success: false, initialized: false, config, errors: blocked };
                // Push initial branch
                try {
                    await git.push(repo, 'origin', config.branch);
                }
                catch (pushErr) {
                    // Push may fail if remote is empty and needs --set-upstream
                    await git.git(['push', '-u', 'origin', config.branch], { cwd: repo });
                }
                return { success: true, initialized: true, config, errors: [] };
            }
        }
        else {
            // No repo URL – init empty local
            const blocked = await commitInitialCapture(agentDir, config, options.selfPackageRoot, async () => {
                await git.init(repo);
                await git.switchNewBranch(repo, config.branch);
            });
            if (blocked.length > 0)
                return { success: false, initialized: false, config, errors: blocked };
            return { success: true, initialized: true, config, errors: [] };
        }
    }
    // Repo exists – if populated, apply it to this device
    const hasCommits = await git.hasCommits(repo);
    if (hasCommits) {
        const errors = [];
        try {
            await applyRepoToLive(agentDir, config);
        }
        catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
        }
        await atomicWriteJson(configPath(agentDir), config);
        await captureBaseline(agentDir);
        return { success: errors.length === 0, initialized: false, config, errors };
    }
    // Empty repo, capture live config
    const blocked = await commitInitialCapture(agentDir, config, options.selfPackageRoot);
    if (blocked.length > 0)
        return { success: false, initialized: false, config, errors: blocked };
    return { success: true, initialized: false, config, errors: [] };
}
/**
 * Create the first commit from this device's live files. Every setup path that
 * publishes live files must go through here so none can skip the secret scan.
 *
 * The scan runs before `prepareRepo` and before the config is written: a blocked
 * setup leaves the device unconfigured, so it can simply be run again.
 *
 * Returns the blocking errors, or an empty array once the commit exists.
 */
async function commitInitialCapture(agentDir, config, selfPackageRoot, prepareRepo) {
    // The commit takes the whole repo tree, so leftovers of an earlier failed
    // setup must be scanned as well as the live files.
    const liveFiles = (await getSyncFilesLive(agentDir, config)).map((file) => path.join(agentDir, file));
    const secrets = await scanSecretsMulti([...liveFiles, ...(await repositoryContentFiles(agentDir, { includeExcluded: true }))]);
    if (secrets.size > 0) {
        return [...secrets.keys()].map((file) => `Secret detected in ${path.relative(agentDir, file)}. Nothing was committed. Remove the secret and run setup again.`);
    }
    await prepareRepo?.();
    await atomicWriteJson(configPath(agentDir), config);
    await captureLiveToRepo(agentDir, config, selfPackageRoot);
    await git.addAll(repoDir(agentDir));
    await git.commit(repoDir(agentDir), 'Initial sync setup');
    await captureBaseline(agentDir);
    return [];
}
function requireDeviceName() {
    return process.env.HOSTNAME || process.env.COMPUTERNAME || 'unknown-device';
}
/**
 * Normalize platform-setting keys, falling back to the defaults and rejecting
 * any MUST_MATCH key (install-identity keys must never be platform-specific).
 */
function normalizePlatformSettingKeys(keys) {
    const base = keys && keys.length ? keys : [...DEFAULT_PLATFORM_SETTING_KEYS];
    return base.filter((k) => {
        if (MUST_MATCH_SETTING_KEYS.has(k)) {
            // Silently drop: a MUST_MATCH key in platformSettingKeys would defeat P2.
            return false;
        }
        return true;
    });
}
/**
 * Normalize includes to safe relative paths relative to agentDir,
 * rejecting any that escape agentDir.
 */
function normalizeIncludes(includes, agentDir) {
    const result = [];
    for (const inc of includes) {
        const resolved = path.resolve(agentDir, inc);
        try {
            assertInside(agentDir, resolved);
        }
        catch {
            continue; // skip paths that escape
        }
        const rel = path.relative(agentDir, resolved);
        result.push(rel);
    }
    return result;
}
/** Point out excluded files that an older version accepted or uploaded. */
async function excludedFileWarnings(agentDir, config) {
    const listed = (config.includes ?? []).filter((include) => isExcluded(path.normalize(include)));
    const synced = new Set(await repositoryContentFiles(agentDir));
    const uploaded = (await repositoryContentFiles(agentDir, { includeExcluded: true })).filter((file) => !synced.has(file));
    return [
        ...listed.map((include) => `${include} is never synced. Remove it from "includes" in .pi-sync/config.json.`),
        ...uploaded.map((file) => {
            const name = path.relative(repoDir(agentDir), file).replace(/\\/g, '/');
            return `${name} is in the repository but is never synced. Delete it there and replace any credentials it contains.`;
        }),
    ];
}
// ── Status ──────────────────────────────────────────────────────────────────
export async function status(options) {
    const agentDir = resolveAgentDir(options.agentDir);
    const cfg = await readJson(configPath(agentDir));
    if (!cfg) {
        return {
            configured: false,
            status: 'unconfigured',
            localChanges: 0,
            repoChanges: 0,
            conflictCount: 0,
        };
    }
    const repo = repoDir(agentDir);
    const repoOk = await git.check(repo);
    if (!repoOk) {
        return {
            configured: true,
            config: cfg,
            status: 'outofsync',
            localChanges: 0,
            repoChanges: 0,
            conflictCount: 0,
        };
    }
    const dirty = await git.isDirty(repo);
    const classified = await classifyChanges(agentDir);
    const localChanges = classified.filter((c) => c.class.startsWith('local_') || c.class === 'conflict').length;
    const conflicts = classified.filter((c) => c.class === 'conflict');
    const mergeInProgress = await git.mergeInProgress(repo);
    // Compare against the last fetched remote state (no network I/O here; the
    // extension fetches on session_start). ahead = unpushed local commits,
    // behind = remote commits not yet merged into the local repo.
    let ahead;
    let behind;
    if (cfg.repoUrl) {
        const counts = await git.aheadBehind(repo, `origin/${cfg.branch}`);
        ahead = counts?.ahead;
        behind = counts?.behind;
    }
    let syncStatus = 'idle';
    if (mergeInProgress)
        syncStatus = 'conflict';
    else if (conflicts.length > 0)
        syncStatus = 'conflict';
    else if (dirty)
        syncStatus = 'dirty';
    // Diverged: unpushed local changes AND remote commits not merged.
    // 'outofsync' more accurately signals that a full sync (merge + push)
    // is needed than 'dirty' (which implies only push is required).
    else if ((ahead ?? 0) > 0 && (behind ?? 0) > 0)
        syncStatus = 'outofsync';
    else if ((ahead ?? 0) > 0)
        syncStatus = 'dirty';
    else if (localChanges > 0 || (behind ?? 0) > 0)
        syncStatus = 'outofsync';
    const lastSync = await getLastSyncTime(agentDir);
    return {
        configured: true,
        config: cfg,
        status: syncStatus,
        localChanges,
        repoChanges: (dirty ? 1 : 0) + (behind ?? 0),
        conflictCount: conflicts.length + (mergeInProgress ? 1 : 0),
        lastSync,
        ahead,
        behind,
    };
}
// ── Remote fetch ────────────────────────────────────────────────────────────
/**
 * Best-effort fetch of the configured remote so subsequent `status()` calls
 * can see commits pushed by other devices. Never throws and performs no
 * network I/O when no remote is configured: offline or auth failures leave
 * the status based on local state only. Intended for low-frequency triggers
 * (session start / extension reload), not polling.
 */
export async function fetchRemote(options) {
    const agentDir = resolveAgentDir(options.agentDir);
    const cfg = await readJson(configPath(agentDir));
    if (!cfg?.repoUrl)
        return false;
    const repo = repoDir(agentDir);
    if (!(await git.check(repo)))
        return false;
    try {
        await git.fetch(repo, 'origin', 30_000);
        return true;
    }
    catch {
        return false;
    }
}
// ── Diff ────────────────────────────────────────────────────────────────────
export async function diff(options) {
    const agentDir = resolveAgentDir(options.agentDir);
    const cfg = await readJson(configPath(agentDir));
    if (!cfg)
        return [];
    const classified = await classifyChanges(agentDir);
    return classified
        .filter((c) => c.class !== 'identical')
        .map((c) => ({
        path: c.path,
        localHash: c.localHash,
        repoHash: c.repoHash,
        baselineHash: c.baselineHash,
        change: diffChange(c.class),
        direction: diffDirection(c.class),
    }));
}
function diffChange(cls) {
    switch (cls) {
        case 'local_added':
        case 'repo_added': return 'add';
        case 'local_modified':
        case 'repo_modified': return 'modify';
        case 'local_deleted':
        case 'repo_deleted': return 'remove';
        case 'conflict': return 'conflict';
        case 'identical': return 'modify'; // unreachable (filtered upstream)
        default: {
            const _exhaustive = cls;
            return _exhaustive;
        }
    }
}
function diffDirection(cls) {
    if (cls.startsWith('local_'))
        return 'local→repo';
    if (cls.startsWith('repo_'))
        return 'repo→local';
    return 'both';
}
// ── Sync ────────────────────────────────────────────────────────────────────
export async function sync(options) {
    const agentDir = resolveAgentDir(options.agentDir);
    await ensureDir(syncDir(agentDir));
    const release = await acquireLock(lockFilePath(agentDir));
    try {
        const cfg = await readJson(configPath(agentDir));
        if (!cfg) {
            return {
                success: false,
                status: 'unconfigured',
                changes: [],
                errors: ['Not configured. Run `pi-sync setup` first.'],
                warnings: [],
            };
        }
        const repo = repoDir(agentDir);
        const repoOk = await git.check(repo);
        if (!repoOk) {
            return {
                success: false,
                status: 'outofsync',
                changes: [],
                errors: ['Sync repository is missing or corrupted.'],
                warnings: [],
            };
        }
        // Check for in-progress merge
        if (await git.mergeInProgress(repo)) {
            return {
                success: false,
                status: 'conflict',
                changes: [],
                errors: ['Merge in progress. Resolve conflicts and run `pi-sync continue`.'],
                warnings: [],
            };
        }
        const changes = [];
        const errors = [];
        const warnings = await excludedFileWarnings(agentDir, cfg);
        // 0. Self-heal: scrub any MUST_MATCH keys from platform files before
        //    classification, so a legacy `packages` split cannot cause a false
        //    conflict that would bypass the normal split path. Then migrate the
        //    manifest to the current schema and enrich it with this machine's
        //    install identity (P4/P6).
        await scrubMustMatchFromPlatformFiles(agentDir);
        await migrateManifest(agentDir, cfg, warnings);
        await enrichManifest(agentDir, cfg, options.selfPackageRoot, warnings);
        // 1. Classify changes
        const classified = await classifyChanges(agentDir);
        // 2. Check for conflicts
        const conflicts = classified.filter((c) => c.class === 'conflict');
        if (conflicts.length > 0) {
            for (const c of conflicts) {
                changes.push({ path: c.path, action: 'conflict', source: 'baseline' });
            }
            return {
                success: false,
                status: 'conflict',
                changes,
                errors: [`${conflicts.length} conflict(s) detected. Use \`pi-sync resolve\` after manual resolution.`],
                warnings,
            };
        }
        // 3. Separate classifications. A missing baseline makes an old repo deletion
        // look like a new local file. Git history disambiguates unchanged stale copies
        // without blocking genuinely new or edited local files.
        const inferredRepoDeletions = new Set();
        for (const c of classified) {
            if (c.class === 'local_added' && await matchesLastDeletedRepoVersion(agentDir, c.path)) {
                inferredRepoDeletions.add(c.path);
            }
        }
        const localOnly = classified.filter((c) => !inferredRepoDeletions.has(c.path) &&
            (c.class === 'local_added' || c.class === 'local_modified' || c.class === 'local_deleted'));
        // 4. Secret scan on all live files that may be copied into the repository.
        const localFilesToStage = localOnly
            .filter((c) => c.localHash !== undefined)
            .map((c) => path.join(agentDir, c.path));
        const secretResults = await scanSecretsMulti(localFilesToStage);
        for (const [fp, result] of secretResults) {
            const relPath = path.relative(agentDir, fp);
            errors.push(`Secret detected in ${relPath}. Commit blocked.`);
            // Remove from localOnly so it won't be staged
            const idx = localOnly.findIndex((c) => c.path === relPath);
            if (idx >= 0)
                localOnly.splice(idx, 1);
        }
        if (secretResults.size > 0) {
            return {
                success: false,
                status: 'dirty',
                changes,
                errors,
                warnings,
            };
        }
        // ===================================================================
        // PHASE 1: Capture safe live changes into common/platform repo, commit
        // ===================================================================
        let localChangesCommitted = false;
        if (localOnly.length > 0) {
            // Copy local changes to repo layout
            for (const c of localOnly) {
                const liveFilePath = path.join(agentDir, c.path);
                const repoLogicalPath = logicalToRepoPath(agentDir, c.path);
                if (await fileExists(liveFilePath)) {
                    await ensureDir(path.dirname(repoLogicalPath));
                    await copyFileAtomic(liveFilePath, repoLogicalPath);
                }
                else if (c.path === 'settings.json') {
                    await fsp.rm(path.join(commonDir(agentDir), 'settings.json'), { force: true });
                    await fsp.rm(platformSettingsPath(agentDir), { force: true });
                }
                else {
                    await fsp.rm(repoLogicalPath, { force: true });
                }
            }
            // Re-split settings.json only when it still exists.
            if (await fileExists(path.join(agentDir, 'settings.json'))) {
                await updateSettingsInRepo(agentDir);
            }
            const candidateRepoFiles = await repositoryContentFiles(agentDir, { includeExcluded: true });
            const repoSecrets = await scanSecretsMulti(candidateRepoFiles);
            if (repoSecrets.size > 0) {
                for (const fp of repoSecrets.keys())
                    errors.push(`Secret detected in ${path.relative(repo, fp)}. Commit blocked.`);
                return { success: false, status: 'dirty', changes, errors, warnings };
            }
            await git.addAll(repo);
            // Check if there are actual changes
            const statusOut = await git.status(repo);
            if (statusOut.trim().length > 0) {
                const message = `Sync update from ${cfg.device} [${new Date().toISOString()}]`;
                try {
                    await git.commit(repo, message);
                    localChangesCommitted = true;
                }
                catch (err) {
                    const errMsg = err instanceof Error ? err.message : String(err);
                    if (!errMsg.includes('nothing to commit')) {
                        errors.push(`Commit failed: ${errMsg}`);
                    }
                }
            }
        }
        // ===================================================================
        // PHASE 2: Fetch and merge origin/<branch>
        // ===================================================================
        // Direct edits in the private clone are supported too. Validate and commit
        // them before fetching so Git can perform a normal three-way merge.
        if (await git.isDirty(repo)) {
            const repoSecrets = await scanSecretsMulti(await repositoryContentFiles(agentDir, { includeExcluded: true }));
            if (repoSecrets.size > 0) {
                for (const fp of repoSecrets.keys())
                    errors.push(`Secret detected in ${path.relative(repo, fp)}. Commit blocked.`);
                return { success: false, status: 'dirty', changes, errors, warnings };
            }
            await git.addAll(repo);
            await git.commit(repo, `Direct config edit from ${cfg.device} [${new Date().toISOString()}]`);
            localChangesCommitted = true;
        }
        let remoteFetchAttempted = false;
        let remoteMerged = false;
        if (cfg.repoUrl) {
            // Fetch
            try {
                await git.fetch(repo);
                remoteFetchAttempted = true;
            }
            catch (err) {
                const errMsg = err instanceof Error ? err.message : String(err);
                warnings.push(`Remote fetch failed (${errMsg}). Working offline.`);
                // If we have local commits, preserve them and return success with warning
                if (localChangesCommitted) {
                    await captureBaseline(agentDir);
                    return {
                        success: true,
                        status: 'dirty',
                        changes: localOnly.map((c) => ({ path: c.path, action: 'modified', source: 'local' })),
                        errors: [],
                        warnings: ['Offline: local changes committed but not pushed. Push when online.'],
                    };
                }
            }
            // Merge if fetch succeeded
            if (remoteFetchAttempted) {
                const remoteBranch = `origin/${cfg.branch}`;
                // Check if remote branch exists
                const remoteRef = await git.git(['rev-parse', '--verify', remoteBranch], { cwd: repo });
                if (remoteRef.exitCode === 0) {
                    // Always attempt merge to incorporate remote changes
                    const mergeResult = await git.git(['merge', '--no-edit', remoteBranch], { cwd: repo });
                    if (mergeResult.exitCode === 0) {
                        remoteMerged = true;
                    }
                    else if ((await git.mergeInProgress(repo)) || (await git.unmergedPaths(repo)).length > 0) {
                        // Do not inspect localized Git output. Repository state is authoritative.
                        errors.push(`Merge conflict detected. Resolve manually then run \`pi-sync continue\`.`);
                        return {
                            success: false,
                            status: 'conflict',
                            changes,
                            errors,
                            warnings,
                        };
                    }
                    else {
                        errors.push(`Merge failed: ${(mergeResult.stderr || mergeResult.stdout).trim()}`);
                        return { success: false, status: 'outofsync', changes, errors, warnings };
                    }
                }
                else {
                    // No remote branch – no merge needed
                    remoteMerged = true;
                }
            }
        }
        // ===================================================================
        // PHASE 3: Apply final repo tree to live
        // ===================================================================
        // A merge can change the repo tree after the initial classification. Re-read
        // it before applying so remote additions, edits, and deletions are handled
        // against the final tree.
        const finalClassified = remoteMerged ? await classifyChanges(agentDir) : classified;
        const preMergeByPath = new Map(classified.map((c) => [c.path, c]));
        const deletedPaths = new Set(inferredRepoDeletions);
        if (remoteMerged) {
            // If the live file matched the pre-merge repo file, a remote deletion is
            // authoritative even when the baseline does not contain that path. This
            // prevents stale live files from being re-added on the next sync.
            for (const c of finalClassified) {
                const before = preMergeByPath.get(c.path);
                if (before?.class === 'identical' && before.repoHash !== undefined && c.repoHash === undefined) {
                    deletedPaths.add(c.path);
                }
            }
        }
        if (remoteMerged || !remoteFetchAttempted) {
            // Apply the full repo tree (this handles all changes introduced by merge).
            await applyRepoToLive(agentDir, cfg);
            for (const c of finalClassified) {
                if (c.class === 'repo_added' || c.class === 'repo_modified') {
                    changes.push({
                        path: c.path,
                        action: c.class === 'repo_added' ? 'added' : 'modified',
                        source: 'repo',
                    });
                }
                if (c.class === 'repo_deleted')
                    deletedPaths.add(c.path);
            }
            // applyRepoToLive copies repo files but cannot infer deletions from files
            // that are absent there, so remove those files explicitly after applying.
            for (const c of finalClassified) {
                if (!deletedPaths.has(c.path) || c.repoHash !== undefined)
                    continue;
                if (c.class === 'conflict') {
                    changes.push({ path: c.path, action: 'conflict', source: 'baseline' });
                    errors.push(`Deletion conflict: ${c.path} deleted in repo but modified locally.`);
                    continue;
                }
                const liveFilePath = path.join(agentDir, c.path);
                assertInside(agentDir, liveFilePath);
                if (await fileExists(liveFilePath)) {
                    const removal = await removeStaleLiveFile(agentDir, c.path, c.localHash);
                    if (removal === 'conflict') {
                        changes.push({ path: c.path, action: 'conflict', source: 'baseline' });
                        errors.push(`Deletion conflict: ${c.path} modified while sync was running; deleted in repo. Resolve manually.`);
                        continue;
                    }
                    changes.push({ path: c.path, action: 'removed', source: 'repo' });
                }
            }
        }
        // ===================================================================
        // PHASE 4: Push
        // ===================================================================
        if (cfg.repoUrl && remoteFetchAttempted) {
            try {
                await git.push(repo, 'origin', cfg.branch);
            }
            catch (err) {
                const errMsg = err instanceof Error ? err.message : String(err);
                warnings.push(`Push failed: ${errMsg}. Changes committed locally.`);
                if (localChangesCommitted) {
                    // Local commit is safely retained
                    await captureBaseline(agentDir);
                    return {
                        success: true,
                        status: 'dirty',
                        changes,
                        errors: [],
                        warnings: ['Local changes committed but not pushed. Push when online.'],
                    };
                }
            }
        }
        // ===================================================================
        // PHASE 5: Capture baseline
        // ===================================================================
        await captureBaseline(agentDir);
        const success = errors.length === 0;
        return {
            success,
            status: success ? 'idle' : 'outofsync',
            changes,
            errors,
            warnings,
        };
    }
    finally {
        await release();
    }
}
// ── ContinueSync ────────────────────────────────────────────────────────────
export async function continueSync(options) {
    const agentDir = resolveAgentDir(options.agentDir);
    await ensureDir(syncDir(agentDir));
    const release = await acquireLock(lockFilePath(agentDir));
    try {
        const cfg = await readJson(configPath(agentDir));
        if (!cfg) {
            return {
                success: false,
                status: 'unconfigured',
                changes: [],
                errors: ['Not configured.'],
                warnings: [],
            };
        }
        const repo = repoDir(agentDir);
        const changes = [];
        const errors = [];
        const warnings = [];
        // Verify a merge is in progress
        if (!(await git.mergeInProgress(repo))) {
            return {
                success: false,
                status: 'dirty',
                changes: [],
                errors: ['No merge in progress. Nothing to continue.'],
                warnings: [],
            };
        }
        // Check for unmerged paths
        const unmerged = await git.unmergedPaths(repo);
        if (unmerged.length > 0) {
            errors.push('Unresolved conflicts remain:');
            for (const p of unmerged) {
                errors.push(`  ${p} – resolve manually then stage with \`git add\``);
            }
            return {
                success: false,
                status: 'conflict',
                changes,
                errors,
                warnings,
            };
        }
        // Stage resolved files
        await git.addAll(repo);
        // Secret scan all staged files
        const diffFiles = await git.git(['diff', '--cached', '--name-only'], { cwd: repo });
        const stagedPaths = diffFiles.stdout.trim().split('\n').filter(Boolean);
        const stagedAbsPaths = stagedPaths.map((p) => {
            // Translate logical paths to absolute
            if (p.startsWith('common/')) {
                return path.join(repo, p);
            }
            else if (p.startsWith('platforms/')) {
                return path.join(repo, p);
            }
            return path.join(repo, p);
        });
        const secretResults = await scanSecretsMulti(stagedAbsPaths);
        for (const [fp, result] of secretResults) {
            const relPath = path.relative(repo, fp);
            errors.push(`Secret detected in ${relPath}. Merge commit blocked.`);
        }
        if (secretResults.size > 0) {
            return {
                success: false,
                status: 'dirty',
                changes,
                errors,
                warnings,
            };
        }
        // Commit the merge
        let mergeCommitted = false;
        try {
            // Use git commit without -m to let git use the default merge message
            // But we need -m for non-interactive
            const { exitCode, stderr } = await git.git(['commit', '--no-edit'], { cwd: repo });
            if (exitCode !== 0) {
                errors.push(`Merge commit failed: ${stderr}`);
            }
            else {
                mergeCommitted = true;
                changes.push({ path: '(merge commit)', action: 'modified', source: 'baseline' });
            }
        }
        catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            if (!errMsg.includes('nothing to commit')) {
                errors.push(errMsg);
            }
            else {
                mergeCommitted = true;
            }
        }
        if (!mergeCommitted) {
            return {
                success: false,
                status: 'conflict',
                changes,
                errors,
                warnings,
            };
        }
        // Apply final repo tree to live
        await applyRepoToLive(agentDir, cfg);
        // Push
        if (cfg.repoUrl) {
            try {
                await git.push(repo, 'origin', cfg.branch);
            }
            catch (err) {
                warnings.push(`Push failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        await captureBaseline(agentDir);
        return {
            success: errors.length === 0,
            status: 'idle',
            changes,
            errors,
            warnings,
        };
    }
    finally {
        await release();
    }
}
// ── Doctor ──────────────────────────────────────────────────────────────────
export async function doctor(options) {
    const agentDir = resolveAgentDir(options.agentDir);
    const issues = [];
    const warnings = [];
    const checks = {};
    // Check config
    const cfg = await readJson(configPath(agentDir));
    if (!cfg) {
        checks['config'] = 'error';
        issues.push('Config file missing. Run `pi-sync setup`.');
    }
    else {
        checks['config'] = 'ok';
    }
    // Check repo
    const repo = repoDir(agentDir);
    const repoOk = await git.check(repo);
    if (!repoOk) {
        checks['repo'] = 'error';
        issues.push('Sync repository is missing or not a Git repository.');
    }
    else {
        checks['repo'] = 'ok';
        // Check remote
        if (cfg?.repoUrl) {
            const remoteUrl = await git.getRemoteUrl(repo);
            if (!remoteUrl) {
                checks['remote'] = 'warn';
                warnings.push('Remote URL not configured despite repoUrl in config.');
            }
            else {
                checks['remote'] = 'ok';
            }
        }
        else {
            checks['remote'] = 'ok';
        }
        // Check dirty
        const dirty = await git.isDirty(repo);
        if (dirty) {
            checks['dirty'] = 'warn';
            warnings.push('Repo has uncommitted changes.');
        }
        else {
            checks['dirty'] = 'ok';
        }
    }
    // Check baseline
    const baseline = await readJson(baselinePath(agentDir));
    if (!baseline) {
        checks['baseline'] = 'warn';
        warnings.push('No baseline snapshot found. Run sync to create one.');
    }
    else {
        checks['baseline'] = 'ok';
    }
    // Check lock
    const lockFile = lockFilePath(agentDir);
    const lockExists = await fileExists(lockFile);
    if (lockExists) {
        checks['lock'] = 'warn';
        warnings.push('Stale lock file may exist. Run sync to clear.');
    }
    else {
        checks['lock'] = 'ok';
    }
    // ── Install-identity checks ───────────────────────────────────────────
    // These detect drift between the synced `packages` value, the global pnpm
    // install providing `pi-sync`, and the pi extension install. See P0.
    await checkInstallIdentity(agentDir, repo, options, checks, issues, warnings);
    const healthy = !Object.values(checks).some((v) => v === 'error');
    return { healthy, issues, warnings, checks };
}
/**
 * Install-identity drift checks for `doctor`.
 *
 * Surfaces the three classes of deviation seen in practice:
 *  - `packages` carrying a local/relative path instead of the shared Git URL
 *  - the `pi-sync` CLI running from a local clone / `link:` instead of a real
 *    global install
 *  - the pi extension not installed (or installed from a different source)
 *  - foreign-platform settings files polluting the repo (a machine writing
 *    another platform's `platforms/<x>/settings.json`)
 *  - the installed package version diverging from the recorded one
 */
async function checkInstallIdentity(agentDir, repo, options, checks, issues, warnings) {
    // ── packages shape ──────────────────────────────────────────────────
    const liveSettings = await readJson(path.join(agentDir, 'settings.json'));
    const packages = Array.isArray(liveSettings?.packages) ? liveSettings.packages : [];
    let packagesOk = true;
    if (packages.length === 0) {
        checks['packages'] = 'warn';
        warnings.push('settings.json has no `packages` entry; the pi-config-sync extension may not be installed.');
        packagesOk = false;
    }
    else {
        for (const spec of packages) {
            if (typeof spec !== 'string' || isLocalPackageSpec(spec)) {
                checks['packages'] = 'error';
                issues.push(`settings.json packages entry ${JSON.stringify(spec)} is a local path, not the shared Git URL. ` +
                    'Replace it with the Git URL and run `pi install <git-url>` on every machine.');
                packagesOk = false;
            }
        }
    }
    if (packagesOk)
        checks['packages'] = 'ok';
    // The set of canonical repo ids declared in settings.packages (remote only).
    const declaredIds = new Set(packages.filter((s) => typeof s === 'string').map(canonicalRepoId).filter((v) => !!v));
    // ── CLI install provenance ──────────────────────────────────────────
    const selfRoot = options.selfPackageRoot ?? defaultSelfPackageRoot();
    const classification = await classifyInstallRoot(selfRoot);
    const selfPkg = await readInstalledPackage(selfRoot);
    // When `doctor` runs via the pi extension, the running module legitimately
    // lives in the pi-managed extension clone (<agentDir>/git/<id>), which pi
    // itself creates via `pi install` and therefore contains `.git`. That is the
    // expected invocation provenance, not CLI drift — the global CLI install is
    // not observable from here, and the `extension` check below verifies the
    // clone's remote separately.
    const invokedViaExtension = isPiExtensionCloneRoot(agentDir, selfRoot);
    if (classification.kind === 'local' && !invokedViaExtension) {
        checks['cli-install'] = 'warn';
        warnings.push(`pi-sync CLI is running from a local clone/link (${selfRoot}), not a global Git install. ` +
            'Run `pnpm add --global <git-url>` to match the shared setup.');
    }
    else {
        checks['cli-install'] = 'ok';
    }
    // ── install ↔ packages match ───────────────────────────────────────
    const selfRepoId = selfPkg?.repositoryUrl ? canonicalRepoId(selfPkg.repositoryUrl) : undefined;
    if (selfPkg && selfRepoId) {
        if (declaredIds.size > 0 && !declaredIds.has(selfRepoId)) {
            checks['install-match'] = 'warn';
            warnings.push(`Installed package repository (${selfPkg.repositoryUrl}) does not match settings.packages (${[...declaredIds].join(', ')}).`);
        }
        else {
            checks['install-match'] = 'ok';
        }
    }
    else if (classification.kind !== 'local') {
        // No repository info and not a local clone — can't verify, leave neutral.
        checks['install-match'] = 'ok';
    }
    // ── pi extension installed & matching ───────────────────────────────
    let extensionOk = true;
    let extensionChecked = false;
    for (const spec of packages) {
        if (typeof spec !== 'string' || isLocalPackageSpec(spec))
            continue;
        const id = canonicalRepoId(spec);
        const clonePath = piExtensionClonePath(agentDir, spec);
        if (!clonePath || !id)
            continue;
        extensionChecked = true;
        if (!(await fileExists(path.join(clonePath, '.git')))) {
            checks['extension'] = 'warn';
            warnings.push(`pi extension for ${spec} is not installed. Run \`pi install ${spec}\`.`);
            extensionOk = false;
            continue;
        }
        const remoteUrl = await git.getRemoteUrl(clonePath);
        const remoteId = remoteUrl ? canonicalRepoId(remoteUrl) : undefined;
        if (!remoteId || remoteId !== id) {
            checks['extension'] = 'warn';
            warnings.push(`pi extension at ${clonePath} tracks ${remoteUrl ?? '(no remote)'}, expected ${spec}.`);
            extensionOk = false;
        }
    }
    if (extensionChecked && extensionOk)
        checks['extension'] = 'ok';
    else if (!extensionChecked && packages.length > 0) {
        // Only local/unknown specs present — packages check already flags those.
        checks['extension'] = 'ok';
    }
    // ── foreign-platform pollution + MUST_MATCH in platform files ─────
    const platformsDir = path.join(repo, 'platforms');
    if (await fileExists(platformsDir)) {
        let pollution = false;
        let mustMatchViolation = false;
        let entries = [];
        try {
            entries = await fsp.readdir(platformsDir, { withFileTypes: true });
        }
        catch {
            entries = [];
        }
        for (const entry of entries) {
            if (!entry.isDirectory())
                continue;
            if (entry.name !== process.platform) {
                const foreignSettings = path.join(platformsDir, entry.name, 'settings.json');
                if (await fileExists(foreignSettings)) {
                    pollution = true;
                    issues.push(`Foreign platform file platforms/${entry.name}/settings.json exists in the repo. ` +
                        `Only the current platform (${process.platform}) should write its own platform settings.`);
                }
            }
            // MUST_MATCH keys must never live in any platform file (P2).
            const platformFile = path.join(platformsDir, entry.name, 'settings.json');
            const ps = await readJson(platformFile);
            if (ps) {
                const violations = Object.keys(ps).filter((k) => MUST_MATCH_SETTING_KEYS.has(k));
                if (violations.length > 0) {
                    mustMatchViolation = true;
                    issues.push(`Install-identity key(s) ${violations.map((v) => `\`${v}\``).join(', ')} found in platforms/${entry.name}/settings.json. ` +
                        'Run `pi-sync sync` to migrate them back to common settings, or `pi-sync install` to repair.');
                }
            }
        }
        checks['platform-pollution'] = pollution ? 'error' : 'ok';
        checks['must-match'] = mustMatchViolation ? 'error' : 'ok';
    }
    else {
        checks['platform-pollution'] = 'ok';
        checks['must-match'] = 'ok';
    }
    // ── install version parity + manifest URL (P4/P6) ─────────────────
    // The manifest is the synced source of truth for install identity. Compare
    // the local install against it so cross-machine drift (different URL or
    // version) is surfaced.
    const manifest = await readJson(manifestPath(agentDir));
    const selfVersion = selfPkg?.version;
    if (manifest?.installVersion && selfVersion && manifest.installVersion !== selfVersion) {
        checks['install-version'] = 'warn';
        warnings.push(`Installed pi-config-sync version (${selfVersion}) differs from the repo manifest (${manifest.installVersion}). Run \`pi-sync install\` to update.`);
    }
    else {
        checks['install-version'] = 'ok';
    }
    if (manifest?.installUrl && selfRepoId) {
        const manifestId = canonicalRepoId(manifest.installUrl);
        if (manifestId && manifestId !== selfRepoId && classification.kind !== 'local') {
            checks['manifest-url'] = 'warn';
            warnings.push(`Installed package repository (${selfPkg?.repositoryUrl}) does not match the manifest installUrl (${manifest.installUrl}). Run \`pi-sync install\` to repair.`);
        }
        else {
            checks['manifest-url'] = 'ok';
        }
    }
    else {
        checks['manifest-url'] = 'ok';
    }
}
// ── Internal helpers ────────────────────────────────────────────────────────
/**
 * Capture a baseline snapshot of all managed files in the agent directory.
 * Stores logical (live-relative) paths with live hashes.
 */
/**
 * Strip ignored setting keys from a settings object.
 */
function stripIgnored(settings) {
    const result = {};
    for (const [key, value] of Object.entries(settings)) {
        if (!IGNORED_SETTING_KEYS.has(key)) {
            result[key] = value;
        }
    }
    return result;
}
/**
 * Compute a normalized hash for settings.json that excludes ignored keys.
 * This is used to compare the live file against the repo-merged baseline.
 */
async function normalizedSettingsHash(agentDir) {
    const liveSettings = await readJson(path.join(agentDir, 'settings.json'));
    if (!liveSettings)
        return undefined;
    const stripped = stripIgnored(liveSettings);
    const content = JSON.stringify(stripped, null, 2) + '\n';
    const { createHash } = await import('node:crypto');
    const hash = createHash('sha256');
    hash.update(content);
    return hash.digest('hex');
}
async function captureBaseline(agentDir) {
    const config = await readJson(configPath(agentDir));
    const files = config ? await getSyncFilesLive(agentDir, config) : [];
    const entries = [];
    for (const file of files) {
        const logicalPath = file.replace(/\\/g, '/');
        if (logicalPath === 'settings.json') {
            // For settings.json, use the repo-merged hash (without ignored keys)
            // so baseline matches the repo-side hash for comparison purposes.
            const hash = await repoHashForLogical(agentDir, 'settings.json');
            if (hash) {
                entries.push({ path: logicalPath, hash });
            }
        }
        else {
            const absPath = path.join(agentDir, file);
            try {
                const hash = await sha256(absPath);
                entries.push({ path: logicalPath, hash });
            }
            catch {
                // skip inaccessible
            }
        }
    }
    const baseline = {
        files: entries,
        timestamp: new Date().toISOString(),
    };
    await atomicWriteJson(baselinePath(agentDir), baseline);
}
/**
 * Get all files that should be synced from the current agent directory.
 * Returns logical paths (relative to agentDir).
 */
async function getSyncFilesLive(agentDir, config) {
    const files = new Set();
    // Root managed files
    for (const rootFile of MANAGED_ROOT_FILES) {
        const absPath = path.join(agentDir, rootFile);
        if (await fileExists(absPath)) {
            files.add(rootFile);
        }
    }
    // Managed dirs
    for (const dir of MANAGED_DIRS) {
        const absDir = path.join(agentDir, dir);
        if (await fileExists(absDir)) {
            const entries = await walk(absDir);
            for (const entry of entries) {
                files.add(path.join(dir, entry.relativePath).replace(/\\/g, '/'));
            }
        }
    }
    // Custom includes
    if (config.includes) {
        for (const pattern of config.includes) {
            if (isExcluded(path.normalize(pattern)))
                continue;
            const absPath = path.join(agentDir, pattern);
            if (await fileExists(absPath)) {
                const stat = await fsp.stat(absPath);
                if (stat.isFile()) {
                    files.add(pattern.replace(/\\/g, '/'));
                }
                else if (stat.isDirectory()) {
                    const entries = await walk(absPath);
                    for (const entry of entries) {
                        files.add(path.join(pattern, entry.relativePath).replace(/\\/g, '/'));
                    }
                }
            }
        }
    }
    return [...files];
}
/**
 * Pure classification from the (baseline, local, repo) tuple.
 * All three hashes are present (string) or absent (undefined).
 * Each branch produces exactly one non-overlapping ChangeClass. Exported for testing.
 */
export function classifyChange(baselineHash, localHash, repoHash) {
    // Agreed state → identical (both absent, both present with same hash, or both deleted)
    if (localHash === repoHash)
        return 'identical';
    // Local present, repo absent
    if (localHash && !repoHash) {
        if (!baselineHash)
            return 'local_added';
        return localHash === baselineHash ? 'repo_deleted' : 'conflict';
    }
    // Local absent, repo present
    if (!localHash && repoHash) {
        if (!baselineHash)
            return 'repo_added';
        return repoHash === baselineHash ? 'local_deleted' : 'conflict';
    }
    // Both present, different hashes
    if (!baselineHash)
        return 'conflict';
    if (localHash === baselineHash)
        return 'repo_modified';
    if (repoHash === baselineHash)
        return 'local_modified';
    return 'conflict';
}
/**
 * Classify changes between baseline, live agent dir, and repo.
 * All paths are logical (relative to agentDir).
 * repo hashes are computed from the repo layout (common/ prefix for most, merged for settings.json).
 */
async function classifyChanges(agentDir) {
    const cfg = await readJson(configPath(agentDir));
    if (!cfg)
        return [];
    const baseline = await readJson(baselinePath(agentDir));
    const baselineMap = new Map();
    if (baseline) {
        for (const entry of baseline.files) {
            baselineMap.set(entry.path.replace(/\\/g, '/'), entry.hash);
        }
    }
    // Get live files (logical paths)
    const liveFiles = await getSyncFilesLive(agentDir, cfg);
    const liveSnapshot = await snapshot(agentDir, liveFiles);
    // Get repo logical paths and compute hashes
    const repoLogicalPaths = await getRepoLogicalPaths(agentDir);
    const repoSnapshot = new Map();
    for (const lp of repoLogicalPaths) {
        const hash = await repoHashForLogical(agentDir, lp);
        if (hash) {
            repoSnapshot.set(lp, hash);
        }
    }
    // Get all unique paths (baseline + live + repo)
    const allPaths = new Set([
        ...baselineMap.keys(),
        ...liveSnapshot.keys(),
        ...repoSnapshot.keys(),
    ]);
    const classified = [];
    for (const p of allPaths) {
        const baselineHash = baselineMap.get(p);
        const localHash = liveSnapshot.get(p);
        const repoHash = repoSnapshot.get(p);
        // For settings.json, normalize the live hash by stripping ignored keys
        // so it can be compared against the repo-merged (no-ignored-keys) baseline.
        let effectiveLocalHash = localHash;
        let effectiveBaselineHash = baselineHash;
        let effectiveRepoHash = repoHash;
        if (p === 'settings.json') {
            effectiveLocalHash = await normalizedSettingsHash(agentDir);
        }
        // Determine class from the (baseline, local, repo) tuple.
        // Each branch produces exactly one non-overlapping ChangeClass.
        const cls = classifyChange(effectiveBaselineHash, effectiveLocalHash, effectiveRepoHash);
        classified.push({ path: p, class: cls, localHash, repoHash, baselineHash });
    }
    return classified;
}
/**
 * Copy a live file into the backups directory before it is overwritten or removed.
 * Keeps the directory structure: flattened names can collide or exceed the
 * file name length limit.
 */
async function backupLiveFile(agentDir, logicalPath) {
    const backupPath = path.join(backupsDir(agentDir), `${Date.now()}-${logicalPath}`);
    await ensureDir(path.dirname(backupPath));
    await copyFileAtomic(path.join(agentDir, logicalPath), backupPath);
}
/** Re-check and remove a stale live file, preserving edits made during sync. */
export async function removeStaleLiveFile(agentDir, logicalPath, classifiedLocalHash) {
    const liveFilePath = path.join(agentDir, logicalPath);
    assertInside(agentDir, liveFilePath);
    const currentHash = await sha256(liveFilePath);
    if (currentHash !== classifiedLocalHash)
        return 'conflict';
    await backupLiveFile(agentDir, logicalPath);
    await fsp.unlink(liveFilePath);
    return 'removed';
}
/**
 * Detect an unchanged live copy of a path that is absent from both the baseline
 * and current repo but was deleted from repo history. This is the only safe
 * subset of no-baseline `local_added` files to treat as stale deletions.
 */
async function matchesLastDeletedRepoVersion(agentDir, logicalPath) {
    if (logicalPath === 'settings.json')
        return false;
    const repo = repoDir(agentDir);
    const repoPath = path.relative(repo, logicalToRepoPath(agentDir, logicalPath)).replace(/\\/g, '/');
    const deletion = await git.git(['log', '-1', '--format=%H', '--diff-filter=D', '--', repoPath], { cwd: repo });
    const deletionCommit = deletion.stdout.trim();
    if (deletion.exitCode !== 0 || !deletionCommit)
        return false;
    const deletedBlob = await git.git(['rev-parse', `${deletionCommit}^:${repoPath}`], { cwd: repo });
    // A file added and deleted in one commit has no parent preimage; leave it as
    // local_added, allowing the stale copy to resurface rather than guessing.
    if (deletedBlob.exitCode !== 0)
        return false;
    try {
        const liveBlob = await git.hashObject(repo, path.join(agentDir, logicalPath));
        return liveBlob === deletedBlob.stdout.trim();
    }
    catch {
        return false;
    }
}
/**
 * Cheap, hash-free fingerprint of everything `status()` depends on: live
 * managed files, repo content files, and key git/baseline metadata
 * (mtime + size only, no file hashing and no git subprocesses). Callers can
 * poll this to decide whether an expensive full `status()` recompute is
 * warranted. Returns 'unconfigured' when no sync config exists.
 */
export async function statusFingerprint(options) {
    const agentDir = resolveAgentDir(options.agentDir);
    const cfg = await readJson(configPath(agentDir));
    if (!cfg)
        return 'unconfigured';
    const statEntry = async (label, absPath) => {
        try {
            const st = await fsp.stat(absPath);
            return `${label}:${st.mtimeMs}:${st.size}`;
        }
        catch {
            return `${label}:missing`;
        }
    };
    const liveFiles = (await getSyncFilesLive(agentDir, cfg)).sort();
    const repo = repoDir(agentDir);
    const repoFiles = (await repositoryContentFiles(agentDir)).sort();
    const gitDir = path.join(repo, '.git');
    const results = await Promise.all([
        ...liveFiles.map((rel) => statEntry(`live:${rel}`, path.join(agentDir, rel))),
        ...repoFiles.map((abs) => statEntry(`repo:${path.relative(repo, abs)}`, abs)),
        statEntry('config', configPath(agentDir)),
        statEntry('baseline', baselinePath(agentDir)),
        statEntry('git:index', path.join(gitDir, 'index')),
        statEntry('git:HEAD', path.join(gitDir, 'HEAD')),
        statEntry('git:MERGE_HEAD', path.join(gitDir, 'MERGE_HEAD')),
        // The upstream ref can be loose or packed. Include both locations so a
        // fetch that only updates remote-tracking metadata invalidates the gate.
        statEntry('git:upstream', path.join(gitDir, 'refs', 'remotes', 'origin', ...cfg.branch.split('/'))),
        statEntry('git:packed-refs', path.join(gitDir, 'packed-refs')),
        // Local branch ref moves on commit / reset / amend even when the index
        // and content files are unchanged, so ahead/behind changes are caught.
        statEntry('git:branch', path.join(gitDir, 'refs', 'heads', ...cfg.branch.split('/'))),
    ]);
    return results.join('|');
}
/**
 * Get the last sync time from baseline.
 */
async function getLastSyncTime(agentDir) {
    const baseline = await readJson(baselinePath(agentDir));
    return baseline?.timestamp;
}
/**
 * Capture live files into the repo layout (common/ + platforms/).
 */
async function repositoryContentFiles(agentDir, options) {
    const repo = repoDir(agentDir);
    const files = [];
    for (const root of [commonDir(agentDir), path.join(repo, 'platforms')]) {
        if (!(await fileExists(root)))
            continue;
        for (const entry of await walk(root, options))
            files.push(entry.absolutePath);
    }
    return files;
}
async function captureLiveToRepo(agentDir, config, selfPackageRoot) {
    const liveFiles = await getSyncFilesLive(agentDir, config);
    // Write manifest (enriched with install identity — the single source of truth).
    await enrichManifest(agentDir, config, selfPackageRoot);
    // Copy files to common/ (except settings.json which is split)
    for (const logicalPath of liveFiles) {
        if (logicalPath === 'settings.json')
            continue;
        const liveAbs = path.join(agentDir, logicalPath);
        const repoAbs = logicalToRepoPath(agentDir, logicalPath);
        await ensureDir(path.dirname(repoAbs));
        await copyFileAtomic(liveAbs, repoAbs);
    }
    // Split settings.json
    await updateSettingsInRepo(agentDir);
}
/**
 * Apply the repo state to the live agent directory.
 * Uses deep merge for settings.json; copies all other files from common/.
 */
async function applyRepoToLive(agentDir, config) {
    // Apply common files (except settings.json which is merged)
    const common = commonDir(agentDir);
    if (await fileExists(common)) {
        const entries = await walk(common);
        for (const entry of entries) {
            if (entry.relativePath === 'settings.json')
                continue;
            const destPath = path.join(agentDir, entry.relativePath);
            const srcPath = entry.absolutePath;
            if (await fileExists(destPath)) {
                const currentHash = await sha256(destPath);
                const incomingHash = await sha256(srcPath);
                if (currentHash !== incomingHash) {
                    await backupLiveFile(agentDir, entry.relativePath);
                }
            }
            await ensureDir(path.dirname(destPath));
            await copyFileAtomic(srcPath, destPath);
        }
    }
    // Apply merged settings.json (deep merge common + platform)
    await applyMergedSettings(agentDir);
}
/**
 * Deep merge settings.json from common + platform and write to live.
 * Preserves volatile ignored local keys. Backs up the live file if its content changes.
 */
async function applyMergedSettings(agentDir) {
    const liveSettingsPath = path.join(agentDir, 'settings.json');
    const existing = await readJson(liveSettingsPath);
    const commonSettingsPath = path.join(commonDir(agentDir), 'settings.json');
    const commonSettings = await readJson(commonSettingsPath);
    // Start with common settings
    let merged = {};
    if (commonSettings) {
        merged = deepMerge(merged, commonSettings);
    }
    // Overlay platform settings (deep merge)
    const platformSettings = platformSettingsPath(agentDir);
    if (await fileExists(platformSettings)) {
        const ps = await readJson(platformSettings);
        if (ps) {
            merged = deepMerge(merged, ps);
        }
    }
    // Strip all ignored keys from the merged repo settings so legacy repo
    // values never leak through (e.g. a pre-existing defaultModel in
    // common/settings.json). Then re-apply the local values for those keys.
    for (const key of IGNORED_SETTING_KEYS) {
        delete merged[key];
    }
    if (existing) {
        for (const key of IGNORED_SETTING_KEYS) {
            if (key in existing) {
                merged[key] = existing[key];
            }
        }
    }
    // Also covers a live file that is not valid JSON, where `existing` is undefined.
    if ((await fileExists(liveSettingsPath)) && !isDeepStrictEqual(existing, merged)) {
        await backupLiveFile(agentDir, 'settings.json');
    }
    await atomicWriteJson(liveSettingsPath, merged);
}
/**
 * Deep merge two objects. Returns a new object.
 * Platform values override common values at the top level only.
 */
function deepMerge(base, override) {
    const result = { ...base };
    for (const [key, value] of Object.entries(override)) {
        if (value !== null && typeof value === 'object' && !Array.isArray(value) &&
            typeof result[key] === 'object' && result[key] !== null && !Array.isArray(result[key])) {
            result[key] = deepMerge(result[key], value);
        }
        else {
            result[key] = value;
        }
    }
    return result;
}
/**
 * Update settings.json in the repo by splitting into common and platform parts.
 * Also writes the merged result back to live, preserving ignored keys.
 * Accepts an optional config; reads from disk if not provided.
 */
async function updateSettingsInRepo(agentDir, cfg) {
    if (!cfg) {
        cfg = await readJson(configPath(agentDir));
    }
    if (!cfg)
        return;
    const liveSettingsPath = path.join(agentDir, 'settings.json');
    const liveSettings = await readJson(liveSettingsPath);
    if (!liveSettings)
        return;
    const platformKeys = new Set([
        ...(cfg.platformSettingKeys || []),
        ...DEFAULT_PLATFORM_SETTING_KEYS,
    ]);
    const commonSettings = {};
    const platformSettings = {};
    const ignoredLocal = {};
    for (const [key, value] of Object.entries(liveSettings)) {
        if (IGNORED_SETTING_KEYS.has(key)) {
            ignoredLocal[key] = value;
        }
        else if (MUST_MATCH_SETTING_KEYS.has(key)) {
            // Install-identity keys are always common; never split per-platform.
            commonSettings[key] = value;
        }
        else if (platformKeys.has(key)) {
            platformSettings[key] = value;
        }
        else {
            commonSettings[key] = value;
        }
    }
    // Write common settings
    const commonSettingsPath = path.join(commonDir(agentDir), 'settings.json');
    await ensureDir(path.dirname(commonSettingsPath));
    await atomicWriteJson(commonSettingsPath, commonSettings);
    // Write platform settings
    if (Object.keys(platformSettings).length > 0) {
        const psDir = platformSettingsDir(agentDir);
        await ensureDir(psDir);
        await atomicWriteJson(platformSettingsPath(agentDir), platformSettings);
    }
    else {
        await fsp.rm(platformSettingsPath(agentDir), { force: true });
    }
    // Self-heal: scrub any MUST_MATCH keys that linger in platform settings
    // files (e.g. a legacy `packages` split from before this guard existed).
    await scrubMustMatchFromPlatformFiles(agentDir);
    // Write live settings back (merged common + platform + ignored local)
    const filteredLive = { ...commonSettings, ...platformSettings, ...ignoredLocal };
    await atomicWriteJson(liveSettingsPath, filteredLive);
}
/**
 * Remove MUST_MATCH setting keys from every platform settings file in the
 * repo, so install-identity keys cannot survive per-platform. Values are
 * migrated into common/settings.json (existing common values take precedence
 * so the canonical shared value wins over a divergent platform copy). This is
 * the write-time guard (P2/P3): it self-heals legacy state out of platform
 * files on the next sync. Returns the scrubbed keys per platform for reporting.
 */
async function scrubMustMatchFromPlatformFiles(agentDir) {
    const scrubbed = {};
    if (MUST_MATCH_SETTING_KEYS.size === 0)
        return scrubbed;
    const platformsRoot = path.join(repoDir(agentDir), 'platforms');
    if (!(await fileExists(platformsRoot)))
        return scrubbed;
    let entries = [];
    try {
        entries = await fsp.readdir(platformsRoot, { withFileTypes: true });
    }
    catch {
        return scrubbed;
    }
    // Read common settings once; MUST_MATCH values get merged here.
    const commonSettingsPath = path.join(commonDir(agentDir), 'settings.json');
    const commonSettings = (await readJson(commonSettingsPath)) || {};
    let commonChanged = false;
    for (const entry of entries) {
        if (!entry.isDirectory())
            continue;
        const platformFile = path.join(platformsRoot, entry.name, 'settings.json');
        const ps = await readJson(platformFile);
        if (!ps)
            continue;
        const keysToRemove = Object.keys(ps).filter((k) => MUST_MATCH_SETTING_KEYS.has(k));
        if (keysToRemove.length === 0)
            continue;
        scrubbed[entry.name] = keysToRemove;
        // Migrate the platform value into common (only if common lacks the key,
        // so the canonical shared value always wins).
        for (const k of keysToRemove) {
            if (!(k in commonSettings)) {
                commonSettings[k] = ps[k];
                commonChanged = true;
            }
        }
        const cleaned = {};
        for (const [k, v] of Object.entries(ps)) {
            if (MUST_MATCH_SETTING_KEYS.has(k))
                continue;
            cleaned[k] = v;
        }
        if (Object.keys(cleaned).length === 0) {
            await fsp.rm(platformFile, { force: true });
        }
        else {
            await atomicWriteJson(platformFile, cleaned);
        }
    }
    if (commonChanged) {
        await ensureDir(path.dirname(commonSettingsPath));
        await atomicWriteJson(commonSettingsPath, commonSettings);
    }
    return scrubbed;
}
/**
 * True when `existing` is a manifest whose `schemaVersion` is *greater* than the
 * version this pi-config-sync understands. Such a manifest was written by a
 * newer pi-config-sync and may carry fields this code does not know about; it
 * must not be overwritten/downgraded by an older machine during rolling
 * upgrades.
 */
function isManifestNewerThanCurrent(existing) {
    const schema = existing?.schemaVersion;
    return typeof schema === 'number' && schema > MANIFEST_SCHEMA_VERSION;
}
/**
 * Migrate the repo manifest to the current schema version. Upgrades legacy
 * manifests (schemaVersion 1 or unset, or v2 carrying a conflict-prone
 * `updatedAt`) in place: adds `schemaVersion`, strips `updatedAt` (v3), renames
 * the legacy `version` field, and preserves existing install-identity fields.
 * Returns true if the manifest was changed (so the caller can commit it).
 *
 * Refuses to downgrade a manifest written by a newer pi-config-sync (see
 * {@link isManifestNewerThanCurrent}); instead it leaves the manifest untouched
 * and, when `warnings` is provided, records a warning so the user knows to
 * upgrade this device.
 */
async function migrateManifest(agentDir, config, warnings) {
    const manifestFilePath = manifestPath(agentDir);
    const existing = await readJson(manifestFilePath);
    // Legacy manifests used `version: 1` for the manifest itself.
    const legacyVersion = existing?.version;
    const existingSchema = existing?.schemaVersion;
    const current = MANIFEST_SCHEMA_VERSION;
    if (isManifestNewerThanCurrent(existing)) {
        warnings?.push(`Manifest schemaVersion ${existingSchema} is newer than this pi-config-sync supports (${current}); ` +
            `not migrating to avoid downgrading. Upgrade pi-config-sync on this device.`);
        return false;
    }
    const needsMigration = !existing || existingSchema !== current;
    if (!needsMigration)
        return false;
    const migrated = {
        schemaVersion: current,
        device: existing?.device || config.device,
        platform: existing?.platform || config.platform,
        createdAt: existing?.createdAt || new Date().toISOString(),
        installUrl: existing?.installUrl,
        installVersion: existing?.installVersion,
    };
    void legacyVersion;
    await atomicWriteJson(manifestFilePath, migrated);
    return true;
}
/**
 * Enrich the manifest with the running package's install identity (Git URL +
 * version) so it propagates to all machines via sync. The manifest is the
 * single source of truth for install identity: a new machine reads it to know
 * what to install, and `doctor` compares each machine's install against it.
 *
 * Only writes when a field actually changes, to avoid churn on every sync.
 * Returns true if the manifest was updated (so the caller can commit it).
 */
async function enrichManifest(agentDir, config, selfPackageRoot, warnings) {
    const manifestFilePath = manifestPath(agentDir);
    const existing = await readJson(manifestFilePath);
    // Refuse to overwrite a manifest written by a newer pi-config-sync (would
    // downgrade schemaVersion and clobber newer fields). See migrateManifest.
    if (isManifestNewerThanCurrent(existing)) {
        warnings?.push(`Manifest schemaVersion ${existing?.schemaVersion} is newer than this pi-config-sync supports (${MANIFEST_SCHEMA_VERSION}); ` +
            `not enriching to avoid downgrading. Upgrade pi-config-sync on this device.`);
        return false;
    }
    const root = selfPackageRoot ?? defaultSelfPackageRoot();
    const pkg = await readInstalledPackage(root);
    const next = {
        schemaVersion: MANIFEST_SCHEMA_VERSION,
        device: config.device,
        platform: config.platform,
        createdAt: existing?.createdAt || new Date().toISOString(),
        installUrl: pkg?.repositoryUrl ?? existing?.installUrl,
        installVersion: pkg?.version ?? existing?.installVersion,
    };
    // Only write if a material install-identity field changed, so the
    // manifest is not rewritten (and re-committed) on every sync.
    const changed = !existing ||
        existing.schemaVersion !== next.schemaVersion ||
        existing.installUrl !== next.installUrl ||
        existing.installVersion !== next.installVersion;
    if (!changed)
        return false;
    await atomicWriteJson(manifestFilePath, next);
    return true;
}
/**
 * Apply repo state to live directory (used by `apply` command).
 */
export async function apply(options) {
    const agentDir = resolveAgentDir(options.agentDir);
    const cfg = await readJson(configPath(agentDir));
    if (!cfg) {
        return {
            success: false,
            status: 'unconfigured',
            changes: [],
            errors: ['Not configured. Run `pi-sync setup` first.'],
            warnings: [],
        };
    }
    const repo = repoDir(agentDir);
    const repoOk = await git.check(repo);
    if (!repoOk) {
        return {
            success: false,
            status: 'outofsync',
            changes: [],
            errors: ['Sync repository is missing or not a Git repository.'],
            warnings: [],
        };
    }
    const changes = [];
    const errors = [];
    const warnings = [];
    // Apply common files (except settings.json)
    const common = commonDir(agentDir);
    if (await fileExists(common)) {
        const entries = await walk(common);
        for (const entry of entries) {
            if (entry.relativePath === 'settings.json')
                continue;
            const destPath = path.join(agentDir, entry.relativePath);
            const srcPath = entry.absolutePath;
            // Backup existing
            if (await fileExists(destPath)) {
                await backupLiveFile(agentDir, entry.relativePath);
            }
            await ensureDir(path.dirname(destPath));
            await copyFileAtomic(srcPath, destPath);
            changes.push({ path: entry.relativePath, action: 'modified', source: 'common' });
        }
    }
    // Apply merged settings
    await applyMergedSettings(agentDir);
    changes.push({ path: 'settings.json', action: 'modified', source: 'common' });
    await captureBaseline(agentDir);
    return {
        success: errors.length === 0,
        status: 'idle',
        changes,
        errors,
        warnings,
    };
}
//# sourceMappingURL=sync.js.map