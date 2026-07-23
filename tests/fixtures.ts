import * as path from 'node:path';
import * as fsp from 'node:fs/promises';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { setup } from '../src/sync.js';
import { atomicWriteJson, ensureDir } from '../src/files.js';

export const GIT_REMOTE = 'https://github.com/m-weida/pi-config-sync.git';
export const GIT_SPEC = `git:${GIT_REMOTE}`;

/**
 * Version of the package under test. Fixture-internal `setup()` calls record
 * the install identity via `defaultSelfPackageRoot()` (this repo's
 * package.json), so fixtures that simulate an installed store package must
 * use the same version to stay decoupled from version bumps.
 */
export const SELF_VERSION: string = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8')) as { version: string }
).version;

export interface AgentFixture {
  agentDir: string;
  remoteDir: string;
}

interface FixtureTemplates {
  emptyRemote: string;
  configuredAgent: string;
  configuredRemote: string;
  extensionClone: string;
}

let templatesPromise: Promise<FixtureTemplates> | undefined;
const preparedAgentPromises = new Map<string, Promise<AgentFixture>>();

function runGit(args: string[], cwd?: string): void {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    shell: false,
    stdio: 'pipe',
  });
  if (result.status !== 0) {
    const details = [result.error?.message, result.stderr, result.stdout].filter(Boolean).join(': ');
    const status = result.status ?? 'unknown';
    throw new Error(`git ${args.join(' ')} failed (exit status ${status}): ${details || 'no output'}`);
  }
}

async function initializeTemplates(): Promise<FixtureTemplates> {
  const root = mkdtempSync(path.join(tmpdir(), 'pi-sync-fixtures-'));
  const emptyRemote = path.join(root, 'empty-remote.git');
  runGit(['init', '--bare', emptyRemote]);

  const configuredRemote = path.join(root, 'configured-remote.git');
  runGit(['init', '--bare', configuredRemote]);
  const configuredAgent = path.join(root, 'configured-agent');
  await ensureDir(configuredAgent);
  await atomicWriteJson(path.join(configuredAgent, 'settings.json'), {
    theme: 'dark',
    packages: [GIT_SPEC],
  });
  const setupResult = await setup({
    agentDir: configuredAgent,
    repoUrl: configuredRemote,
    device: 'fixture-device',
    branch: 'main',
  });
  if (!setupResult.success) {
    throw new Error(`Unable to initialize configured fixture: ${setupResult.errors.join('; ')}`);
  }

  const extensionClone = path.join(root, 'extension-clone');
  await ensureDir(extensionClone);
  runGit(['init'], extensionClone);
  runGit(['remote', 'add', 'origin', GIT_REMOTE], extensionClone);

  return { emptyRemote, configuredAgent, configuredRemote, extensionClone };
}

function getTemplates(): Promise<FixtureTemplates> {
  templatesPromise ??= initializeTemplates();
  return templatesPromise;
}

async function copyTree(source: string, destination: string): Promise<void> {
  await fsp.cp(source, destination, { recursive: true });
}

async function rewriteCopiedRemote(agentDir: string, sourceRemote: string, remoteDir: string): Promise<void> {
  // Use `git remote set-url` rather than editing .git/config as text: on
  // Windows git escapes backslashes in stored URLs, so string replacement of
  // the source path silently no-ops and the copy keeps pointing at the
  // shared template remote (cross-test pollution via fetch/push).
  const repoGitDir = path.join(agentDir, '.pi-sync', 'repo');
  runGit(['remote', 'set-url', 'origin', remoteDir], repoGitDir);
  const current = spawnSync('git', ['remote', 'get-url', 'origin'], {
    cwd: repoGitDir,
    encoding: 'utf-8',
    shell: false,
  });
  const actual = (current.stdout ?? '').trim();
  if (current.status !== 0 || actual !== remoteDir) {
    throw new Error(
      `Failed to repoint copied repo from ${sourceRemote} to ${remoteDir} (origin is ${actual || '<unset>'})`,
    );
  }

  const configPath = path.join(agentDir, '.pi-sync', 'config.json');
  const config = JSON.parse(await fsp.readFile(configPath, 'utf8')) as Record<string, unknown>;
  config.repoUrl = remoteDir;
  await atomicWriteJson(configPath, config);
}

async function prepareAgentTemplate(settings: Record<string, unknown>): Promise<AgentFixture> {
  const templates = await getTemplates();
  const root = await fsp.mkdtemp(path.join(tmpdir(), 'pi-sync-prepared-'));
  const remoteDir = path.join(root, 'remote.git');
  const agentDir = path.join(root, 'agent');
  await copyTree(templates.emptyRemote, remoteDir);
  await ensureDir(agentDir);
  await atomicWriteJson(path.join(agentDir, 'settings.json'), settings);
  const setupResult = await setup({
    agentDir,
    repoUrl: remoteDir,
    device: 'fixture-device',
    branch: 'main',
  });
  if (!setupResult.success) {
    throw new Error(`Unable to prepare fixture: ${setupResult.errors.join('; ')}`);
  }
  return { agentDir, remoteDir };
}

/** Create an initialized fixture, amortizing Git setup per settings shape. */
export async function createBareAgent(
  base: string,
  settings: Record<string, unknown>,
): Promise<AgentFixture> {
  const key = JSON.stringify(settings);
  let templatePromise = preparedAgentPromises.get(key);
  if (!templatePromise) {
    templatePromise = prepareAgentTemplate(settings);
    preparedAgentPromises.set(key, templatePromise);
  }
  const template = await templatePromise;
  const remoteDir = path.join(base, 'remote.git');
  const agentDir = path.join(base, 'agent');
  await copyTree(template.remoteDir, remoteDir);
  await copyTree(template.agentDir, agentDir);
  await rewriteCopiedRemote(agentDir, template.remoteDir, remoteDir);
  return { agentDir, remoteDir };
}

/**
 * Copy a fully configured agent and its committed bare remote. The copied
 * repository is independent of the template and points at the copied remote.
 */
export async function createConfiguredAgent(
  base: string,
  settings?: Record<string, unknown>,
): Promise<AgentFixture> {
  const templates = await getTemplates();
  const remoteDir = path.join(base, 'remote.git');
  const agentDir = path.join(base, 'agent');
  await copyTree(templates.configuredRemote, remoteDir);
  await copyTree(templates.configuredAgent, agentDir);

  await rewriteCopiedRemote(agentDir, templates.configuredRemote, remoteDir);

  if (settings) {
    await atomicWriteJson(path.join(agentDir, 'settings.json'), settings);
  }
  return { agentDir, remoteDir };
}

/** Copy the matching pi extension clone into an agent without spawning Git. */
export async function addExtensionClone(agentDir: string): Promise<string> {
  const templates = await getTemplates();
  const cloneDir = path.join(agentDir, 'git', 'github.com', 'm-weida', 'pi-config-sync');
  await ensureDir(path.dirname(cloneDir));
  await copyTree(templates.extensionClone, cloneDir);
  return cloneDir;
}
