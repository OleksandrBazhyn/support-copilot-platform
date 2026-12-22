import { defineConfig } from 'vitest/config';
import { FIXTURE_GATEWAY_KEYS } from './test/support/fixture-keys.js';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // fixtures only: `.test` never resolves, the keys are not real
    env: {
      NODE_ENV: 'test',
      USPACY_DOMAIN: 'uspacy.example.test',
      USPACY_EMAIL: 'gateway@example.test',
      USPACY_PASSWORD: 'fixture-password',
      USPACY_OWNER_ID: '7',
      GATEWAY_KEYS: FIXTURE_GATEWAY_KEYS,
      ALLOWED_AUDIO_HOSTS: 'audio.example.test',
    },
  },
});
