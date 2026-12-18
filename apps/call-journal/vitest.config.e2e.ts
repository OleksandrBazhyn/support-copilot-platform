import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // e2e tests must never touch the real database from .env
    env: {
      DB_PATH: ':memory:',
      NODE_ENV: 'test',
      WEBHOOK_TOKEN: 'x'.repeat(32),
      OPERATOR_EXTENSIONS: '4550',
      // processing is on by default and needs these; `.test` never resolves
      USPACY_DOMAIN: 'uspacy.example.test',
      USPACY_EMAIL: 'support@example.test',
      USPACY_PASSWORD: 'fixture-password',
    },
  },
});
