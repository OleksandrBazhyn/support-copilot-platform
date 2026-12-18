// Not real keys: fixtures shared by the e2e config and the specs, so a change
// in one place cannot leave the other behind. Different characters, as the
// environment validation requires of a real key.
export const FIXTURE_KEYS = {
  'call-journal': 'cj-q7Zr3Lm9Xv2Kd8Wn5Tb1Hc4Gs6Jy0Fp',
  n8n: 'n8-q7Zr3Lm9Xv2Kd8Wn5Tb1Hc4Gs6Jy0Fp9',
} as const;

export const FIXTURE_GATEWAY_KEYS = Object.entries(FIXTURE_KEYS)
  .map(([name, key]) => `${name}:${key}`)
  .join(',');
