import { z } from 'zod';

// a bare host name: no scheme, port or path. Used for the company's Uspacy and
// for the audio hosts, which are compared with `URL.host`: a port never
// matches, so none is allowed here either.
const HOST_NAME =
  /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+(xn--[a-z0-9-]+|[a-z]{2,})$/i;

const splitList = (value: string) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

// Catches the typo, not a weak secret: 32 times "a" fails, a pattern such as
// "abcdefgh" repeated does not. The real protection is generating the key
// with `openssl rand`, as .env.example says.
const MIN_DISTINCT_KEY_CHARS = 8;

// A message never repeats the value: a rejected key must not reach the logs.
const consumerKey = z
  .string()
  .regex(/^[A-Za-z0-9_-]+:[A-Za-z0-9_-]{32,}$/, {
    message:
      'GATEWAY_KEYS must be name:key pairs; a key is at least 32 characters of A-Z, a-z, 0-9, _ and -, a name has the same characters',
  })
  .transform((pair) => {
    const [name, key] = pair.split(':') as [string, string];
    return { name, key };
  })
  .refine(({ key }) => new Set(key).size >= MIN_DISTINCT_KEY_CHARS, {
    message: `GATEWAY_KEYS: a key needs at least ${MIN_DISTINCT_KEY_CHARS} different characters; generate one with openssl rand -hex 32`,
  });

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  // not call-journal's 3000: both run on one machine
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  // loopback only: the gateway is not for the LAN (D-44)
  HOST: z.string().min(1).default('127.0.0.1'),
  USPACY_DOMAIN: z.string().regex(HOST_NAME, {
    message:
      'USPACY_DOMAIN must be a host name without https://, e.g. company.uspacy.ua',
  }),
  USPACY_EMAIL: z.email(),
  USPACY_PASSWORD: z
    .string()
    .min(1, { message: 'USPACY_PASSWORD is required' }),
  // the Uspacy user whose deals are counted (`GET /deals/created-count`): the
  // numeric id of the person, not a secret but not for the repository either
  USPACY_OWNER_ID: z.coerce
    .number({ message: 'USPACY_OWNER_ID must be a positive whole number' })
    .int({ message: 'USPACY_OWNER_ID must be a positive whole number' })
    .positive({ message: 'USPACY_OWNER_ID must be a positive whole number' }),
  GATEWAY_KEYS: z
    .string()
    .transform(splitList)
    .pipe(
      z
        .array(consumerKey)
        .min(1, { message: 'GATEWAY_KEYS needs at least one consumer' })
        .refine(
          (list) => new Set(list.map((item) => item.name)).size === list.length,
          { message: 'GATEWAY_KEYS has a consumer name used twice' },
        )
        .refine(
          (list) => new Set(list.map((item) => item.key)).size === list.length,
          { message: 'GATEWAY_KEYS has a key used by two consumers' },
        ),
    ),
  // no default: an empty list would silently reject everything, a built-in
  // one would silently allow something
  ALLOWED_AUDIO_HOSTS: z
    .string()
    .transform((value) => splitList(value).map((host) => host.toLowerCase()))
    .pipe(
      z
        .array(
          z.string().regex(HOST_NAME, {
            message:
              'ALLOWED_AUDIO_HOSTS must be host names without https://, separated by commas',
          }),
        )
        .min(1, { message: 'ALLOWED_AUDIO_HOSTS needs at least one host' }),
    ),
});

export type Env = z.infer<typeof envSchema>;

export const validateEnv = (env: Record<string, unknown>): Env => {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid environment variables: ${result.error.message}`);
  }
  return result.data;
};
