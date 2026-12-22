import { validateEnv } from './env.validation.js';

// 32 characters, all different enough to pass the strength check
const key = (id: string) => id.padEnd(32, 'q7Zr3Lm9Xv2Kd8Wn5Tb1Hc4Gs6Jy0Fp');
const required = {
  USPACY_DOMAIN: 'company.example.test',
  USPACY_EMAIL: 'gateway@example.test',
  USPACY_PASSWORD: 'fixture-password',
  USPACY_OWNER_ID: '7',
  GATEWAY_KEYS: `call-journal:${key('a')},n8n:${key('b')}`,
  ALLOWED_AUDIO_HOSTS: 'audio.example.test',
};

const messageFor = (overrides: Record<string, unknown>) => {
  try {
    validateEnv({ ...required, ...overrides });
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected validateEnv to throw');
};

describe('validateEnv', () => {
  it('returns parsed values and drops unknown variables', () => {
    expect(validateEnv({ ...required, OTHER: 'x' })).toEqual({
      NODE_ENV: 'production',
      PORT: 3001,
      HOST: '127.0.0.1',
      USPACY_DOMAIN: 'company.example.test',
      USPACY_EMAIL: 'gateway@example.test',
      USPACY_PASSWORD: 'fixture-password',
      USPACY_OWNER_ID: 7,
      GATEWAY_KEYS: [
        { name: 'call-journal', key: key('a') },
        { name: 'n8n', key: key('b') },
      ],
      ALLOWED_AUDIO_HOSTS: ['audio.example.test'],
    });
  });

  it.each([
    'USPACY_DOMAIN',
    'USPACY_EMAIL',
    'USPACY_PASSWORD',
    'USPACY_OWNER_ID',
    'GATEWAY_KEYS',
    'ALLOWED_AUDIO_HOSTS',
  ])('requires %s', (name) => {
    const rest: Record<string, string> = { ...required };
    delete rest[name];

    expect(() => validateEnv(rest)).toThrow(name);
    expect(() => validateEnv({ ...rest, [name]: '' })).toThrow(name);
  });

  describe('GATEWAY_KEYS', () => {
    it('trims spaces and ignores empty items', () => {
      const env = validateEnv({
        ...required,
        GATEWAY_KEYS: ` n8n:${key('b')} , ,`,
      });

      expect(env.GATEWAY_KEYS).toEqual([{ name: 'n8n', key: key('b') }]);
    });

    it('rejects a key shorter than 32 characters, without echoing it', () => {
      const short = 'shortkey-not-for-logs';

      const message = messageFor({ GATEWAY_KEYS: `n8n:${short}` });

      expect(message).toContain('GATEWAY_KEYS');
      expect(message).not.toContain(short);
    });

    it('rejects a key made of too few different characters', () => {
      const weak = 'ab'.repeat(16);

      const message = messageFor({ GATEWAY_KEYS: `n8n:${weak}` });

      expect(message).toContain('different characters');
      expect(message).not.toContain(weak);
    });

    it.each(['n8n', ':' + key('a'), `n8n:${key('a')}:x`])(
      'rejects a malformed pair %#',
      (pair) => {
        expect(() => validateEnv({ ...required, GATEWAY_KEYS: pair })).toThrow(
          'GATEWAY_KEYS',
        );
      },
    );

    it('rejects a name used twice and a key used twice', () => {
      expect(() =>
        validateEnv({
          ...required,
          GATEWAY_KEYS: `n8n:${key('a')},n8n:${key('b')}`,
        }),
      ).toThrow('name used twice');
      expect(() =>
        validateEnv({
          ...required,
          GATEWAY_KEYS: `n8n:${key('a')},cj:${key('a')}`,
        }),
      ).toThrow('key used by two consumers');
    });
  });

  describe('ALLOWED_AUDIO_HOSTS', () => {
    it('lowercases, trims and keeps several hosts', () => {
      const env = validateEnv({
        ...required,
        ALLOWED_AUDIO_HOSTS: ' Audio.Example.test, cdn.example.test ',
      });

      expect(env.ALLOWED_AUDIO_HOSTS).toEqual([
        'audio.example.test',
        'cdn.example.test',
      ]);
    });

    it('accepts a punycode top-level domain', () => {
      const env = validateEnv({
        ...required,
        ALLOWED_AUDIO_HOSTS: 'cdn.example.xn--p1ai',
      });

      expect(env.ALLOWED_AUDIO_HOSTS).toEqual(['cdn.example.xn--p1ai']);
    });

    it.each([
      'https://audio.example.test',
      'audio.example.test/path',
      'audio.example.test:8443',
      'localhost',
    ])('rejects %s: only bare host names', (value) => {
      expect(() =>
        validateEnv({ ...required, ALLOWED_AUDIO_HOSTS: value }),
      ).toThrow('ALLOWED_AUDIO_HOSTS');
    });
  });

  it('rejects a USPACY_DOMAIN with a scheme', () => {
    expect(() =>
      validateEnv({
        ...required,
        USPACY_DOMAIN: 'https://company.example.test',
      }),
    ).toThrow('USPACY_DOMAIN');
  });

  it('parses PORT as a number and rejects an out-of-range one', () => {
    expect(validateEnv({ ...required, PORT: '8080' }).PORT).toBe(8080);
    expect(() => validateEnv({ ...required, PORT: '70000' })).toThrow('PORT');
  });

  it.each(['0', '-3', '1.5', 'abc'])('rejects USPACY_OWNER_ID %s', (value) => {
    expect(() => validateEnv({ ...required, USPACY_OWNER_ID: value })).toThrow(
      'USPACY_OWNER_ID',
    );
  });
});
