// Not real keys: fixtures shared by the e2e config and the specs, so a change
// in one place cannot leave the other behind.
export const FIXTURE_KEYS = {
  'call-journal': 'a'.repeat(32),
  n8n: 'b'.repeat(32),
} as const;

export const FIXTURE_GATEWAY_KEYS = Object.entries(FIXTURE_KEYS)
  .map(([name, key]) => `${name}:${key}`)
  .join(',');
