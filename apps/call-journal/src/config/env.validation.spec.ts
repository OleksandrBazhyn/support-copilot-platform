import { envSchema, validateEnv } from './env.validation.js';

const token = 'x'.repeat(32);
const apiKey = 'n'.repeat(32);
const gateway = {
  USPACY_GATEWAY_URL: 'http://uspacy-gateway.example.test:3001',
  USPACY_GATEWAY_KEY: 'k'.repeat(32),
};
const llm = {
  OPENAI_API_KEY: 'sk-fixture-q7Zr3Lm9Xv2Kd8Wn5Tb1Hc4Gs6Jy0Fp',
  OPENAI_MODEL: 'fixture-model',
};
const required = {
  DB_PATH: './data/test.sqlite',
  WEBHOOK_TOKEN: token,
  N8N_API_KEY: apiKey,
  OPERATOR_EXTENSIONS: '4550',
  ...gateway,
  ...llm,
};

describe('validateEnv', () => {
  it('returns parsed values and drops unknown variables', () => {
    const env = { ...required, NODE_ENV: 'test' };

    expect(validateEnv({ ...env, PORT: '8080', OTHER: 'x' })).toEqual({
      ...env,
      OPERATOR_EXTENSIONS: ['4550'],
      PORT: 8080,
      HOST: '127.0.0.1',
      BACKUP_KEEP: 14,
      EVENTS_KEEP_DAYS: 90,
      TICKET_CANDIDATE_DAYS: 14,
      MIN_TRANSCRIBE_SEC: 3,
      PROCESSING_ENABLED: true,
    });
  });

  it('leaves Whisper off when WHISPER_URL is not set or blank', () => {
    expect(validateEnv(required).WHISPER_URL).toBeUndefined();
    expect(
      validateEnv({ ...required, WHISPER_URL: '' }).WHISPER_URL,
    ).toBeUndefined();
  });

  it('defaults PORT to 3000', () => {
    expect(validateEnv(required).PORT).toBe(3000);
  });

  it('defaults NODE_ENV to production', () => {
    expect(validateEnv(required).NODE_ENV).toBe('production');
  });

  it('keeps 14 database copies unless told otherwise', () => {
    expect(validateEnv(required).BACKUP_KEEP).toBe(14);
    expect(validateEnv({ ...required, BACKUP_KEEP: '3' }).BACKUP_KEEP).toBe(3);
  });

  it('keeps the call events for 90 days unless told otherwise (D-86)', () => {
    expect(validateEnv(required).EVENTS_KEEP_DAYS).toBe(90);
    expect(
      validateEnv({ ...required, EVENTS_KEEP_DAYS: '30' }).EVENTS_KEEP_DAYS,
    ).toBe(30);
  });

  it.each(['0', '-1', '1.5', 'many', '4000'])(
    'rejects EVENTS_KEEP_DAYS=%s',
    (value) => {
      expect(() =>
        validateEnv({ ...required, EVENTS_KEEP_DAYS: value }),
      ).toThrow(/EVENTS_KEEP_DAYS/);
    },
  );

  it.each(['0', '-1', '1.5', 'many'])('rejects BACKUP_KEEP=%s', (value) => {
    expect(() => validateEnv({ ...required, BACKUP_KEEP: value })).toThrow(
      /BACKUP_KEEP/,
    );
  });

  it('processes calls unless PROCESSING_ENABLED is false', () => {
    expect(validateEnv(required).PROCESSING_ENABLED).toBe(true);
    expect(
      validateEnv({ ...required, PROCESSING_ENABLED: 'false' })
        .PROCESSING_ENABLED,
    ).toBe(false);
  });

  it('requires N8N_API_KEY, and an empty one does not pass', () => {
    expect(() => validateEnv({ ...required, N8N_API_KEY: '' })).toThrow(
      /N8N_API_KEY/,
    );
  });

  it('throws an error that names the invalid variable', () => {
    expect(() => validateEnv({ ...required, DB_PATH: '' })).toThrow(/DB_PATH/);
  });

  describe('gateway settings', () => {
    const withoutGateway = {
      DB_PATH: './data/test.sqlite',
      WEBHOOK_TOKEN: token,
      N8N_API_KEY: apiKey,
      OPERATOR_EXTENSIONS: '4550',
    };

    it.each(['USPACY_GATEWAY_URL', 'USPACY_GATEWAY_KEY'])(
      'requires %s while processing is on, and names it',
      (name) => {
        const env: Record<string, unknown> = { ...required };
        delete env[name];

        expect(() => validateEnv(env)).toThrow(new RegExp(name));
        expect(() => validateEnv({ ...env, [name]: '' })).toThrow(
          new RegExp(name),
        );
      },
    );

    it('does not ask for them while processing is off', () => {
      const env = { ...withoutGateway, PROCESSING_ENABLED: 'false' };

      expect(validateEnv(env).USPACY_GATEWAY_URL).toBeUndefined();
    });

    it.each([
      'uspacy-gateway:3001',
      'ftp://uspacy-gateway',
      'http://user:pass@uspacy-gateway:3001',
    ])('rejects the address %j', (value) => {
      expect(() =>
        validateEnv({ ...required, USPACY_GATEWAY_URL: value }),
      ).toThrow(/USPACY_GATEWAY_URL/);
    });

    it.each(['http://127.0.0.1:3001', 'https://gateway.example.test/prefix'])(
      'accepts the address %j',
      (value) => {
        expect(
          validateEnv({ ...required, USPACY_GATEWAY_URL: value })
            .USPACY_GATEWAY_URL,
        ).toBe(value);
      },
    );

    it.each(['short', `${'k'.repeat(31)}!`])(
      'rejects the weak or malformed key %j',
      (value) => {
        expect(() =>
          validateEnv({ ...required, USPACY_GATEWAY_KEY: value }),
        ).toThrow(/USPACY_GATEWAY_KEY/);
      },
    );

    it('does not put the key into the error', () => {
      const key = `${'k'.repeat(31)}!`;

      let message = '';
      try {
        validateEnv({ ...required, USPACY_GATEWAY_KEY: key });
      } catch (error) {
        message = (error as Error).message;
      }

      expect(message).toContain('USPACY_GATEWAY_KEY');
      expect(message).not.toContain(key);
    });
  });
});

describe('validateEnv, LLM settings', () => {
  it.each(['OPENAI_API_KEY', 'OPENAI_MODEL'])(
    'requires %s while processing is on, and names it',
    (name) => {
      const env: Record<string, unknown> = { ...required };
      delete env[name];

      expect(() => validateEnv(env)).toThrow(new RegExp(name));
      expect(() => validateEnv({ ...env, [name]: '' })).toThrow(
        new RegExp(name),
      );
    },
  );

  it('does not ask for them while processing is off', () => {
    const env = {
      DB_PATH: './data/test.sqlite',
      WEBHOOK_TOKEN: token,
      N8N_API_KEY: apiKey,
      OPERATOR_EXTENSIONS: '4550',
      PROCESSING_ENABLED: 'false',
      OPENAI_API_KEY: '',
      OPENAI_MODEL: '',
    };

    const parsed = validateEnv(env);

    expect(parsed.OPENAI_API_KEY).toBeUndefined();
    expect(parsed.OPENAI_MODEL).toBeUndefined();
  });

  it.each(['sk-key with space', 'sk-key\n', 'sk-ключ'])(
    'rejects the malformed key %j',
    (value) => {
      expect(() => validateEnv({ ...required, OPENAI_API_KEY: value })).toThrow(
        /OPENAI_API_KEY/,
      );
    },
  );

  it.each(['two words', 'model\n'])('rejects the model %j', (value) => {
    expect(() => validateEnv({ ...required, OPENAI_MODEL: value })).toThrow(
      /OPENAI_MODEL/,
    );
  });

  it('does not put the key into the error', () => {
    const key = 'sk-secret key';

    let message = '';
    try {
      validateEnv({ ...required, OPENAI_API_KEY: key });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('OPENAI_API_KEY');
    expect(message).not.toContain(key);
  });
});

describe('envSchema', () => {
  const valid = {
    DB_PATH: './data/test.sqlite',
    NODE_ENV: 'development',
    PORT: 3000,
    HOST: '127.0.0.1',
    WHISPER_URL: 'http://127.0.0.1:8000',
    WEBHOOK_TOKEN: token,
    N8N_API_KEY: apiKey,
    OPERATOR_EXTENSIONS: '4550, 4551',
    ...gateway,
    ...llm,
  };

  it('accepts a valid environment', () => {
    expect(envSchema.parse(valid)).toEqual({
      ...valid,
      OPERATOR_EXTENSIONS: ['4550', '4551'],
      BACKUP_KEEP: 14,
      EVENTS_KEEP_DAYS: 90,
      TICKET_CANDIDATE_DAYS: 14,
      MIN_TRANSCRIBE_SEC: 3,
      PROCESSING_ENABLED: true,
    });
  });

  it.each([
    ['DB_PATH is missing', { DB_PATH: undefined }, 'DB_PATH'],
    ['DB_PATH is empty', { DB_PATH: '' }, 'DB_PATH'],
    ['NODE_ENV has a typo', { NODE_ENV: 'devlopment' }, 'NODE_ENV'],
    ['PORT is not a number', { PORT: 'abc' }, 'PORT'],
    ['PORT is empty', { PORT: '' }, 'PORT'],
    ['PORT is out of range', { PORT: '70000' }, 'PORT'],
    ['HOST is empty', { HOST: '' }, 'HOST'],
    ['WEBHOOK_TOKEN is missing', { WEBHOOK_TOKEN: undefined }, 'WEBHOOK_TOKEN'],
    [
      'WEBHOOK_TOKEN is too short',
      { WEBHOOK_TOKEN: 'x'.repeat(31) },
      'WEBHOOK_TOKEN',
    ],
    [
      'WEBHOOK_TOKEN is not URL safe',
      { WEBHOOK_TOKEN: `${'x'.repeat(40)}/` },
      'WEBHOOK_TOKEN',
    ],
    ['N8N_API_KEY is missing', { N8N_API_KEY: undefined }, 'N8N_API_KEY'],
    [
      'N8N_API_KEY is too short',
      { N8N_API_KEY: 'n'.repeat(31) },
      'N8N_API_KEY',
    ],
    [
      'N8N_API_KEY is not header safe',
      { N8N_API_KEY: `${'n'.repeat(40)} ` },
      'N8N_API_KEY',
    ],
    [
      'OPERATOR_EXTENSIONS is empty',
      { OPERATOR_EXTENSIONS: '' },
      'OPERATOR_EXTENSIONS',
    ],
    [
      'OPERATOR_EXTENSIONS is missing',
      { OPERATOR_EXTENSIONS: undefined },
      'OPERATOR_EXTENSIONS',
    ],
    ['WHISPER_URL is not a URL', { WHISPER_URL: 'whisper' }, 'WHISPER_URL'],
  ])('rejects when %s', (_case, override, variable) => {
    const result = envSchema.safeParse({ ...valid, ...override });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path[0])).toEqual([
      variable,
    ]);
  });
});

describe('TICKET_CANDIDATE_DAYS', () => {
  const parse = (value?: string) =>
    validateEnv({ ...required, TICKET_CANDIDATE_DAYS: value })
      .TICKET_CANDIDATE_DAYS;

  it('looks 14 days back for candidate tickets unless told otherwise (D-20)', () => {
    expect(parse(undefined)).toBe(14);
  });

  it('accepts a whole number of days', () => {
    expect(parse('1')).toBe(1);
    expect(parse('30')).toBe(30);
    expect(parse('365')).toBe(365);
  });

  it.each(['0', '-1', '1.5', 'many', '', '366', '99999999999'])(
    'rejects TICKET_CANDIDATE_DAYS=%j',
    (value) => {
      expect(() => parse(value)).toThrow(/TICKET_CANDIDATE_DAYS/);
    },
  );
});

describe('MIN_TRANSCRIBE_SEC', () => {
  const parse = (value?: string) =>
    validateEnv({ ...required, MIN_TRANSCRIBE_SEC: value }).MIN_TRANSCRIBE_SEC;

  it('skips calls shorter than 3 s unless told otherwise (D-52)', () => {
    expect(parse(undefined)).toBe(3);
    expect(parse('')).toBe(3);
  });

  it('accepts a whole number of seconds, 0 included', () => {
    expect(parse('0')).toBe(0);
    expect(parse('10')).toBe(10);
  });

  it.each(['-1', '1.5', 'many', '61'])(
    'rejects MIN_TRANSCRIBE_SEC=%j',
    (value) => {
      expect(() => parse(value)).toThrow(/MIN_TRANSCRIBE_SEC/);
    },
  );
});
