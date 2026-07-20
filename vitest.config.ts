import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Git and process-heavy fixtures contend for Windows runner I/O. Keep the
    // default parallelism elsewhere, but cap Windows to two workers.
    maxWorkers: process.platform === 'win32' ? 2 : undefined,
  },
});
