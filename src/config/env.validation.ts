import { z } from 'zod';

export const envSchema = z.object({
  DB_PATH: z.string().min(1, { message: 'DB_PATH is required' }),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'), // Default to 'production' if not provided. DB must not be recreated in production, so we default to production to avoid accidental data loss.
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // loopback only: the UI and /api must not be reachable from the LAN
  HOST: z.string().min(1).default('127.0.0.1'),
});

export type Env = z.infer<typeof envSchema>;

export const validateEnv = (env: Record<string, unknown>): Env => {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid environment variables: ${result.error.message}`);
  }
  return result.data;
};
