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
      N8N_API_KEY: 'n'.repeat(32),
      OPERATOR_EXTENSIONS: '4550',
      // processing is on by default and needs these; `.test` never resolves
      USPACY_GATEWAY_URL: 'http://uspacy-gateway.example.test:3001',
      USPACY_GATEWAY_KEY: 'k'.repeat(32),
      // fixtures: nothing calls the LLM in e2e tests
      OPENAI_API_KEY: 'sk-fixture-key',
      OPENAI_MODEL: 'fixture-model',
    },
  },
});
