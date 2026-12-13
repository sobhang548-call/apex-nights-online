import path from 'node:path';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest(async () => {
      const migrations = await readD1Migrations(path.join(import.meta.dirname, 'migrations'));
      return {
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            PUBLIC_ORIGIN: 'https://apex-nights.test',
            TURNSTILE_SECRET_KEY: 'test-only-turnstile-secret',
            REALTIMEKIT_ACCOUNT_ID: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            REALTIMEKIT_APP_ID: '11111111-1111-4111-8111-111111111111',
            REALTIMEKIT_PRESET_NAME: 'apex-audio-only',
            REALTIMEKIT_APP_SECRET: 'test-only-realtimekit-secret',
          },
        },
      };
    }),
  ],
  test: {
    include: ['worker-tests/**/*.test.js'],
    setupFiles: ['./worker-tests/setup.js'],
    fileParallelism: false,
    testTimeout: 30000,
  },
});
