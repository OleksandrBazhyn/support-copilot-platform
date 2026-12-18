import { z } from 'zod';

// an empty value counts as not set: .env.example has them empty
const blankToUndefined = (value: unknown) => (value === '' ? undefined : value);

// the host of the company's Uspacy, without https://
const HOST = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

export const envSchema = z.object({
  DB_PATH: z.string().min(1, { message: 'DB_PATH is required' }),
  // an unset value must mean the strictest mode; the DB schema does not depend
  // on it, since only migrations change the schema
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // loopback only: the UI and /api must not be reachable from the LAN
  HOST: z.string().min(1).default('127.0.0.1'),
  // not set: Whisper is off and Uspacy is the only transcriber (D-12)
  WHISPER_URL: z.preprocess(blankToUndefined, z.url().optional()),
  // only calls with one of these extensions are stored, e.g. "4550,4551"
  OPERATOR_EXTENSIONS: z
    .string()
    .transform((value) => value.split(',').map((item) => item.trim()))
    .pipe(
      z.array(
        z.string().regex(/^\d{3,6}$/, {
          message: 'OPERATOR_EXTENSIONS must be extensions separated by commas',
        }),
      ),
    ),
  // how many database copies of each kind (on shutdown, before a migration)
  // are kept in `backups/` next to the database file
  BACKUP_KEEP: z.coerce.number().int().min(1).max(365).default(14),
  // false: calls are accepted and queued, but the worker leaves them pending
  PROCESSING_ENABLED: z.stringbool().default(true),
  // needed while PROCESSING_ENABLED is true: see validateEnv
  USPACY_DOMAIN: z.preprocess(
    blankToUndefined,
    z
      .string()
      .regex(HOST, {
        message:
          'USPACY_DOMAIN must be a host name without https://, e.g. company.uspacy.ua',
      })
      .optional(),
  ),
  USPACY_EMAIL: z.preprocess(blankToUndefined, z.email().optional()),
  USPACY_PASSWORD: z.preprocess(blankToUndefined, z.string().optional()),
  WEBHOOK_TOKEN: z
    .string()
    .min(32, { message: 'WEBHOOK_TOKEN must be at least 32 characters' })
    // it is one segment of the URL path: '/', '?', '#' would break the route
    .regex(/^[A-Za-z0-9_-]+$/, {
      message: 'WEBHOOK_TOKEN may contain only A-Z, a-z, 0-9, _ and -',
    }),
});

export type Env = z.infer<typeof envSchema>;

const USPACY_REQUIRED = [
  'USPACY_DOMAIN',
  'USPACY_EMAIL',
  'USPACY_PASSWORD',
] as const;

export const validateEnv = (env: Record<string, unknown>): Env => {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid environment variables: ${result.error.message}`);
  }

  // the worker signs in to Uspacy; with processing off, calls only queue up
  // and the app must still start without these
  if (result.data.PROCESSING_ENABLED) {
    const missing = USPACY_REQUIRED.filter((name) => !result.data[name]);
    if (missing.length) {
      throw new Error(
        `Invalid environment variables: ${missing.join(', ')} required while PROCESSING_ENABLED is true`,
      );
    }
  }
  return result.data;
};
