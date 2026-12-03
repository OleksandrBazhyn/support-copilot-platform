import { envSchema, validateEnv } from './env.validation.js';

describe('validateEnv', () => {
  it('returns parsed values and drops unknown variables', () => {
    const env = { DB_PATH: './data/test.sqlite', NODE_ENV: 'test' };

    expect(validateEnv({ ...env, PORT: '8080', OTHER: 'x' })).toEqual({
      ...env,
      PORT: 8080,
      HOST: '127.0.0.1',
    });
  });

  it('defaults PORT to 3000', () => {
    expect(validateEnv({ DB_PATH: './data/test.sqlite' }).PORT).toBe(3000);
  });

  it('defaults NODE_ENV to production', () => {
    expect(validateEnv({ DB_PATH: './data/test.sqlite' }).NODE_ENV).toBe(
      'production',
    );
  });

  it('throws an error that names the invalid variable', () => {
    expect(() => validateEnv({ DB_PATH: '' })).toThrow(/DB_PATH/);
  });
});

describe('envSchema', () => {
  const valid = {
    DB_PATH: './data/test.sqlite',
    NODE_ENV: 'development',
    PORT: 3000,
    HOST: '127.0.0.1',
  };

  it('accepts a valid environment', () => {
    expect(envSchema.parse(valid)).toEqual(valid);
  });

  it.each([
    ['DB_PATH is missing', { DB_PATH: undefined }, 'DB_PATH'],
    ['DB_PATH is empty', { DB_PATH: '' }, 'DB_PATH'],
    ['NODE_ENV has a typo', { NODE_ENV: 'devlopment' }, 'NODE_ENV'],
    ['PORT is not a number', { PORT: 'abc' }, 'PORT'],
    ['PORT is empty', { PORT: '' }, 'PORT'],
    ['PORT is out of range', { PORT: '70000' }, 'PORT'],
    ['HOST is empty', { HOST: '' }, 'HOST'],
  ])('rejects when %s', (_case, override, variable) => {
    const result = envSchema.safeParse({ ...valid, ...override });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path[0])).toEqual([
      variable,
    ]);
  });
});
