import { z } from 'zod';

// an empty value counts as not set: .env.example has them empty
const blankToUndefined = (value: unknown) => (value === '' ? undefined : value);

export const envSchema = z.object({
  DB_PATH: z.string().min(1, { message: 'DB_PATH is required' }),
  // an unset value must mean the strictest mode; the DB schema does not depend
  // on it, since only migrations change the schema
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // loopback only: the UI and /api must not be reachable from the LAN
  HOST: z.string().min(1).default('127.0.0.1'),
  // not set: Whisper is off and the gateway is the only transcriber (D-12)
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
  // how many days the events of the calls are kept (D-86); older ones are
  // deleted every night
  EVENTS_KEEP_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  // how many days back a call looks for a ticket to join (D-20); counted from
  // the call's start, not from now
  TICKET_CANDIDATE_DAYS: z.coerce.number().int().min(1).max(365).default(14),
  // calls shorter than this many seconds are skipped, not transcribed: Uspacy
  // answers 500 for a 1 s record and the call would repeat forever (D-52).
  // 0 skips only calls of 0 s; an unknown duration is never skipped. At most
  // 60: a typo must not silently skip every ordinary call
  MIN_TRANSCRIBE_SEC: z.preprocess(
    blankToUndefined,
    z.coerce.number().int().min(0).max(60).default(3),
  ),
  // false: calls are accepted and queued, but the worker leaves them pending
  PROCESSING_ENABLED: z.stringbool().default(true),
  // the Uspacy gateway; both are needed while PROCESSING_ENABLED is true:
  // see validateEnv
  USPACY_GATEWAY_URL: z.preprocess(
    blankToUndefined,
    z
      .url({ protocol: /^https?$/ })
      .refine((value) => !new URL(value).username && !new URL(value).password, {
        message: 'USPACY_GATEWAY_URL must not hold a user name or password',
      })
      .optional(),
  ),
  // the consumer key from GATEWAY_KEYS of the gateway, without the name
  USPACY_GATEWAY_KEY: z.preprocess(
    blankToUndefined,
    z
      .string()
      .min(32, { message: 'USPACY_GATEWAY_KEY must be at least 32 characters' })
      .regex(/^[A-Za-z0-9_-]+$/, {
        message: 'USPACY_GATEWAY_KEY may contain only A-Z, a-z, 0-9, _ and -',
      })
      .optional(),
  ),
  // the LLM that writes the notes (D-51); both are needed while
  // PROCESSING_ENABLED is true: see validateEnv. The model is not in the code
  // (D-16): it is chosen by comparison in TEL-4.3
  OPENAI_API_KEY: z.preprocess(
    blankToUndefined,
    z
      .string()
      // it goes into the Authorization header
      .regex(/^[\x21-\x7E]+$/, {
        message: 'OPENAI_API_KEY must be printable characters without spaces',
      })
      .optional(),
  ),
  OPENAI_MODEL: z.preprocess(
    blankToUndefined,
    z
      .string()
      .regex(/^[\x21-\x7E]+$/, {
        message: 'OPENAI_MODEL must be a model name without spaces',
      })
      .optional(),
  ),
  WEBHOOK_TOKEN: z
    .string()
    .min(32, { message: 'WEBHOOK_TOKEN must be at least 32 characters' })
    // it is one segment of the URL path: '/', '?', '#' would break the route
    .regex(/^[A-Za-z0-9_-]+$/, {
      message: 'WEBHOOK_TOKEN may contain only A-Z, a-z, 0-9, _ and -',
    }),
  // the key n8n sends in the X-API-Key header to /api/* (D-1); it goes into a
  // header, so printable characters without spaces only
  N8N_API_KEY: z
    .string()
    .min(32, { message: 'N8N_API_KEY must be at least 32 characters' })
    .regex(/^[A-Za-z0-9_-]+$/, {
      message: 'N8N_API_KEY may contain only A-Z, a-z, 0-9, _ and -',
    }),
});

export type Env = z.infer<typeof envSchema>;

// the worker calls the gateway and the LLM
const PROCESSING_REQUIRED = [
  'USPACY_GATEWAY_URL',
  'USPACY_GATEWAY_KEY',
  'OPENAI_API_KEY',
  'OPENAI_MODEL',
] as const;

export const validateEnv = (env: Record<string, unknown>): Env => {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid environment variables: ${result.error.message}`);
  }

  // with processing off, calls only queue up and the app must still start
  // without these
  if (result.data.PROCESSING_ENABLED) {
    const missing = PROCESSING_REQUIRED.filter((name) => !result.data[name]);
    if (missing.length) {
      throw new Error(
        `Invalid environment variables: ${missing.join(', ')} required while PROCESSING_ENABLED is true`,
      );
    }
  }
  return result.data;
};
