import { describe, it, expect } from 'vitest';
import { sha256, atomicWrite, atomicWriteJson, scanSecrets, walk, assertInside } from '../src/files.js';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { IGNORED_SETTING_KEYS, SECRET_PATTERNS, HARD_EXCLUDED, PRIVATE_KEY_PATTERNS } from '../src/types.js';
function tmpDir() {
    return mkdtempSync(path.join(tmpdir(), 'pi-sync-test-'));
}
describe('file utilities', () => {
    describe('sha256', () => {
        it('computes SHA-256 hash of a file', async () => {
            const dir = tmpDir();
            const filePath = path.join(dir, 'test.txt');
            await fs.writeFile(filePath, 'hello world');
            const hash = await sha256(filePath);
            expect(hash).toBe('b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9');
        });
    });
    describe('atomicWrite', () => {
        it('writes and reads back content', async () => {
            const dir = tmpDir();
            const filePath = path.join(dir, 'test.json');
            await atomicWrite(filePath, '{"key":"value"}');
            const content = await fs.readFile(filePath, 'utf-8');
            expect(content).toBe('{"key":"value"}');
        });
        it('atomicWriteJson writes formatted JSON', async () => {
            const dir = tmpDir();
            const filePath = path.join(dir, 'test.json');
            await atomicWriteJson(filePath, { a: 1, b: 2 });
            const content = await fs.readFile(filePath, 'utf-8');
            expect(content).toContain('"a"');
            expect(content).toContain('"b"');
        });
    });
    describe('scanSecrets', () => {
        it('detects private key', async () => {
            const dir = tmpDir();
            const filePath = path.join(dir, 'key.txt');
            await fs.writeFile(filePath, '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA...');
            const result = await scanSecrets(filePath);
            expect(result.secretsFound).toBe(true);
            expect(result.findings.length).toBeGreaterThan(0);
        });
        it('detects GitHub token', async () => {
            const dir = tmpDir();
            const filePath = path.join(dir, 'token.txt');
            await fs.writeFile(filePath, 'ghp_abcdefghijklmnopqrstuvwxyz0123456789');
            const result = await scanSecrets(filePath);
            expect(result.secretsFound).toBe(true);
        });
        it('returns no findings for safe content', async () => {
            const dir = tmpDir();
            const filePath = path.join(dir, 'safe.txt');
            await fs.writeFile(filePath, 'Hello, this is safe content.');
            const result = await scanSecrets(filePath);
            expect(result.secretsFound).toBe(false);
            expect(result.findings).toEqual([]);
        });
        it('detects OpenAI key', async () => {
            const dir = tmpDir();
            const filePath = path.join(dir, 'config.txt');
            await fs.writeFile(filePath, 'api_key=sk-abcdefghijklmnopqrstuvwxyz123456');
            const result = await scanSecrets(filePath);
            expect(result.secretsFound).toBe(true);
        });
        it('detects apiKey in JSON property', async () => {
            const dir = tmpDir();
            const filePath = path.join(dir, 'config.json');
            await fs.writeFile(filePath, '{"apiKey": "sk-abc123def456", "name": "test"}');
            const result = await scanSecrets(filePath);
            expect(result.secretsFound).toBe(true);
        });
        it('detects token in JSON property', async () => {
            const dir = tmpDir();
            const filePath = path.join(dir, 'config.json');
            await fs.writeFile(filePath, '{"token": "ghp_abcdefghijklmnopqrstuvwxyz0123456789"}');
            const result = await scanSecrets(filePath);
            expect(result.secretsFound).toBe(true);
        });
        it('detects password in JSON property', async () => {
            const dir = tmpDir();
            const filePath = path.join(dir, 'config.json');
            await fs.writeFile(filePath, '{"password": "s3cret!", "name": "admin"}');
            const result = await scanSecrets(filePath);
            expect(result.secretsFound).toBe(true);
        });
        it('detects secret in JSON property', async () => {
            const dir = tmpDir();
            const filePath = path.join(dir, 'config.json');
            await fs.writeFile(filePath, '{"secret": "my-secret-value", "visible": true}');
            const result = await scanSecrets(filePath);
            expect(result.secretsFound).toBe(true);
        });
        it('detects credential-bearing URLs', async () => {
            const dir = tmpDir();
            const filePath = path.join(dir, 'config.txt');
            await fs.writeFile(filePath, 'url=https://user:password@example.com/api');
            const result = await scanSecrets(filePath);
            expect(result.secretsFound).toBe(true);
        });
        it('detects short values in JSON property assignments', async () => {
            // Short values (less than 4 chars) should not trigger to minimize false positives
            const dir = tmpDir();
            const filePath = path.join(dir, 'config.json');
            await fs.writeFile(filePath, '{"apiKey": "abc"}'); // only 3 chars
            const result = await scanSecrets(filePath);
            expect(result.secretsFound).toBe(false); // too short
        });
        it('detects apiKey in non-JSON property assignment', async () => {
            const dir = tmpDir();
            const filePath = path.join(dir, 'config.env');
            await fs.writeFile(filePath, 'apiKey=sk-abcdefghijklmnopqrstuvwxyz123456');
            const result = await scanSecrets(filePath);
            expect(result.secretsFound).toBe(true);
        });
        it('does not flag short token values to minimize false positives', async () => {
            const dir = tmpDir();
            const filePath = path.join(dir, 'config.json');
            await fs.writeFile(filePath, '{"token": "abc"}'); // too short for the pattern
            const result = await scanSecrets(filePath);
            expect(result.secretsFound).toBe(false);
        });
    });
    describe('walk', () => {
        it('returns files recursively', async () => {
            const dir = tmpDir();
            await fs.mkdir(path.join(dir, 'sub'), { recursive: true });
            await fs.writeFile(path.join(dir, 'a.txt'), 'a');
            await fs.writeFile(path.join(dir, 'sub', 'b.txt'), 'b');
            const entries = await walk(dir);
            expect(entries.length).toBe(2);
            expect(entries.map((e) => e.relativePath).sort()).toEqual([path.join('sub', 'b.txt'), 'a.txt'].sort());
        });
        it('skips hard-excluded directories', async () => {
            const dir = tmpDir();
            await fs.mkdir(path.join(dir, 'node_modules'), { recursive: true });
            await fs.writeFile(path.join(dir, 'node_modules', 'pkg.js'), 'pkg');
            await fs.writeFile(path.join(dir, 'keep.txt'), 'keep');
            const entries = await walk(dir);
            expect(entries.length).toBe(1);
            expect(entries[0].relativePath).toBe('keep.txt');
        });
        it('skips .git directories', async () => {
            const dir = tmpDir();
            await fs.mkdir(path.join(dir, '.git'), { recursive: true });
            await fs.writeFile(path.join(dir, '.git', 'config'), 'conf');
            await fs.writeFile(path.join(dir, 'file.txt'), 'file');
            const entries = await walk(dir);
            expect(entries.length).toBe(1);
            expect(entries[0].relativePath).toBe('file.txt');
        });
        it('skips git and npm top-level directories', async () => {
            const dir = tmpDir();
            await fs.mkdir(path.join(dir, 'git'), { recursive: true });
            await fs.writeFile(path.join(dir, 'git', 'config'), 'git config');
            await fs.mkdir(path.join(dir, 'npm'), { recursive: true });
            await fs.writeFile(path.join(dir, 'npm', 'config'), 'npm config');
            await fs.writeFile(path.join(dir, 'keep.txt'), 'keep');
            const entries = await walk(dir);
            expect(entries.length).toBe(1);
            expect(entries[0].relativePath).toBe('keep.txt');
        });
        it('skips private-key files', async () => {
            const dir = tmpDir();
            await fs.writeFile(path.join(dir, 'id_rsa'), 'ssh-rsa AAAAB3...');
            await fs.writeFile(path.join(dir, 'id_ed25519'), 'ssh-ed25519 AAAA...');
            await fs.writeFile(path.join(dir, 'cert.pem'), 'cert content');
            await fs.writeFile(path.join(dir, 'secret.key'), 'key content');
            await fs.writeFile(path.join(dir, 'keep.txt'), 'keep');
            const entries = await walk(dir);
            expect(entries.length).toBe(1);
            expect(entries[0].relativePath).toBe('keep.txt');
        });
    });
    describe('assertInside', () => {
        it('passes for paths inside base', () => {
            expect(() => assertInside('/base', '/base/file.txt')).not.toThrow();
            expect(() => assertInside('/base', '/base/sub/file.txt')).not.toThrow();
        });
        it('throws for paths outside base', () => {
            expect(() => assertInside('/base', '/other/file.txt')).toThrow();
            expect(() => assertInside('/base', '/base/../outside.txt')).toThrow();
        });
    });
});
describe('secret patterns', () => {
    it('matches private key pattern', () => {
        expect(SECRET_PATTERNS[0].test('-----BEGIN PRIVATE KEY-----')).toBe(true);
        expect(SECRET_PATTERNS[0].test('-----BEGIN RSA PRIVATE KEY-----')).toBe(true);
    });
    it('matches GitHub PAT', () => {
        expect(SECRET_PATTERNS[1].test('ghp_abcdefghijklmnopqrstuvwxyz0123456789')).toBe(true);
    });
    it('matches OpenAI key', () => {
        expect(SECRET_PATTERNS[6].test('sk-abcdefghijklmnopqrstuvwxyz1234567890')).toBe(true);
    });
    it('matches Anthropic key', () => {
        expect(SECRET_PATTERNS[7].test('sk-ant-abcdefghijklmnopqrstuvwxyz0123456')).toBe(true);
    });
    it('matches apiKey in JSON property', () => {
        const pattern = SECRET_PATTERNS[8]; // JSON property pattern
        expect(pattern.test('"apiKey": "sk-abc123"')).toBe(true);
        expect(pattern.test('"api_key": "abc123"')).toBe(true);
        expect(pattern.test('"token": "abc123"')).toBe(true);
        expect(pattern.test('"password": "abc123"')).toBe(true);
        expect(pattern.test('"secret": "abc123"')).toBe(true);
    });
    it('matches credential URL', () => {
        const pattern = SECRET_PATTERNS[10]; // URL pattern
        expect(pattern.test('https://user:password@example.com')).toBe(true);
        expect(pattern.test('http://user:pass@host.com:8080/path')).toBe(true);
    });
});
describe('PRIVATE_KEY_PATTERNS', () => {
    it('matches .pem files', () => {
        expect(PRIVATE_KEY_PATTERNS[0].test('key.pem')).toBe(true);
        expect(PRIVATE_KEY_PATTERNS[0].test('cert.pem')).toBe(true);
    });
    it('matches .key files', () => {
        expect(PRIVATE_KEY_PATTERNS[1].test('private.key')).toBe(true);
        expect(PRIVATE_KEY_PATTERNS[1].test('my.key')).toBe(true);
    });
    it('matches id_rsa', () => {
        expect(PRIVATE_KEY_PATTERNS[2].test('id_rsa')).toBe(true);
    });
    it('matches id_ed25519', () => {
        expect(PRIVATE_KEY_PATTERNS[3].test('id_ed25519')).toBe(true);
    });
    it('does not match regular files', () => {
        expect(PRIVATE_KEY_PATTERNS[0].test('notes.txt')).toBe(false);
        expect(PRIVATE_KEY_PATTERNS[1].test('notes.txt')).toBe(false);
        expect(PRIVATE_KEY_PATTERNS[2].test('id_rsa.pub')).toBe(false); // .pub is not id_rsa exactly
    });
});
describe('HARD_EXCLUDED', () => {
    it('excludes auth.json', () => {
        expect(HARD_EXCLUDED.has('auth.json')).toBe(true);
    });
    it('excludes trust.json', () => {
        expect(HARD_EXCLUDED.has('trust.json')).toBe(true);
    });
    it('excludes sessions', () => {
        expect(HARD_EXCLUDED.has('sessions')).toBe(true);
    });
    it('excludes .git', () => {
        expect(HARD_EXCLUDED.has('.git')).toBe(true);
    });
    it('excludes .pi-sync', () => {
        expect(HARD_EXCLUDED.has('.pi-sync')).toBe(true);
    });
    it('excludes .env', () => {
        expect(HARD_EXCLUDED.has('.env')).toBe(true);
    });
    it('excludes git', () => {
        expect(HARD_EXCLUDED.has('git')).toBe(true);
    });
    it('excludes npm', () => {
        expect(HARD_EXCLUDED.has('npm')).toBe(true);
    });
});
describe('IGNORED_SETTING_KEYS', () => {
    it('ignores lastChangelogVersion', () => {
        expect(IGNORED_SETTING_KEYS.has('lastChangelogVersion')).toBe(true);
    });
    it('ignores trackingId', () => {
        expect(IGNORED_SETTING_KEYS.has('trackingId')).toBe(true);
    });
});
//# sourceMappingURL=files.test.js.map