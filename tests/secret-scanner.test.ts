import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { scanSecrets } from '../src/files.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'pi-secret-scanner-'));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
});

async function isBlocked(content: string | Buffer): Promise<boolean> {
  const file = path.join(dir, 'candidate.md');
  await fs.writeFile(file, content);
  return (await scanSecrets(file)).secretsFound;
}

// Assembled at runtime so the source never contains a credential-shaped literal.
const chars = (length: number) => 'aB3dE5gH1jK7mN9pQ2sT'.repeat(10).slice(0, length);
const upper = (length: number) => chars(length).toUpperCase();
const pem = (label: string) => `-----BEGIN ${label}-----`;

describe('secret scanner coverage', () => {
  it.each([
    ['Anthropic', `sk-ant-api03-${chars(40)}-${chars(40)}_AA`],
    ['OpenAI project', `sk-proj-${chars(40)}_${chars(40)}`],
    ['OpenAI service account', `sk-svcacct-${chars(60)}`],
    ['OpenRouter', `sk-or-v1-${chars(64)}`],
    ['GitHub fine-grained', `github_pat_${chars(22)}_${chars(59)}`],
    ['GitLab', `glpat-${chars(20)}`],
    ['npm', `npm_${chars(36)}`],
    ['Hugging Face', `hf_${chars(34)}`],
    ['AWS access key', `AKIA${upper(16)}`],
    ['Google', `AIza${chars(35)}`],
    ['Slack', `xoxb-${'1'.repeat(12)}-${chars(24)}`],
    ['OpenSSH private key', pem('OPENSSH PRIVATE KEY')],
    ['EC private key', pem('EC PRIVATE KEY')],
    ['encrypted private key', pem('ENCRYPTED PRIVATE KEY')],
    ['PGP private key', pem('PGP PRIVATE KEY BLOCK')],
  ])('blocks an unquoted %s credential', async (_name, credential) => {
    expect(await isBlocked(`KEY=${credential}\n`)).toBe(true);
  });

  it.each(['MISTRAL_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN', 'DB_PASSWORD', 'CLIENT_SECRET'])(
    'blocks a literal value for the environment variable %s in JSON',
    async (name) => {
      expect(await isBlocked(`{ "env": { "${name}": "plain-value" } }`)).toBe(true);
    },
  );

  it.each(['$MY_API_KEY', '${KEY}', '${KEY:-}', '${env:KEY}', '${input:brave-key}', '${{ secrets.KEY }}', '%MY_KEY%'])(
    'accepts the reference %s, which contains no secret',
    async (reference) => {
      expect(await isBlocked(`{ "GITHUB_TOKEN": "${reference}" }`)).toBe(false);
      expect(await isBlocked(`{ "apiKey": "${reference}" }`)).toBe(false);
      expect(await isBlocked(`apiKey: '${reference}'`)).toBe(false);
    },
  );

  it.each([
    '${KEY:-real-default}',
    '$MY_KEY-and-more',
    '%MY_KEY%x',
    '%Summer2024%',
    '${{ hunter2-S3cret! }}',
    '${prod:Zx81kQp0aa}',
    '${correct-horse-battery-staple}',
  ])('blocks %s, which may be a literal password', async (value) => {
    expect(await isBlocked(`{ "password": "${value}" }`)).toBe(true);
  });

  it('blocks a key that follows an escaped line break', async () => {
    expect(await isBlocked(JSON.stringify({ prompt: `key:\nsk-ant-api03-${chars(60)}` }))).toBe(true);
    expect(await isBlocked(JSON.stringify({ prompt: `key:\nAKIA${upper(16)}` }))).toBe(true);
  });

  it('stays fast on long reference-like values', async () => {
    const started = Date.now();
    await isBlocked(`"token":"$${'a_'.repeat(200_000)}`);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it.each([
    ['UTF-16 LE', (text: string) => Buffer.from(`\uFEFF${text}`, 'utf16le')],
    ['UTF-16 BE', (text: string) => Buffer.from(`\uFEFF${text}`, 'utf16le').swap16()],
  ])('blocks a secret in a %s file', async (_name, encode) => {
    expect(await isBlocked(encode(`token ghp_${chars(36)}\r\n`))).toBe(true);
    expect(await isBlocked(encode('# Nothing to see\r\n'))).toBe(false);
  });

  it.each([
    'Set ANTHROPIC_API_KEY (it starts with sk-ant-) in your shell.',
    'export OPENAI_API_KEY=sk-proj-...',
    'Use github_pat_ tokens, not ghp_ ones.',
    pem('PUBLIC KEY'),
    pem('CERTIFICATE'),
    '{ "maxTokens": 4096, "tokenizer": "cl100k_base" }',
    '{ "MY_TOKEN": "$TOKEN", "OTHER_API_KEY": "<your key>", "THIRD_API_KEY": "<YOUR_KEY>" }',
    '{ "pad_token": "[PAD]", "next_page_token": "nextPageToken", "forgot_password": "Forgot your password?" }',
    'a risk-ant-colony-optimisation-with-a-very-long-descriptive-name',
  ])('accepts ordinary text: %s', async (text) => {
    expect(await isBlocked(text)).toBe(false);
  });
});
