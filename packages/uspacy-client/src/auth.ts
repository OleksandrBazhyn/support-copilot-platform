import { z } from 'zod';
import { defineEndpoint } from './endpoint.js';

// Both answer with two tokens: `jwt` goes into `Authorization: Bearer` of
// ordinary requests, `refreshToken` only into the refresh call. And how long
// the `jwt` lives.
const session = z.object({
  jwt: z.string(),
  refreshToken: z.string(),
  expireInSeconds: z.number(),
});

export const signInEndpoint = defineEndpoint({
  name: 'sign_in',
  method: 'POST',
  path: '/auth/v1/auth/sign_in',
  body: z.object({ email: z.string(), password: z.string() }),
  response: session,
});

/** Called with the current `refreshToken` as the Bearer, not the `jwt`. */
export const refreshEndpoint = defineEndpoint({
  name: 'refresh_token',
  method: 'POST',
  path: '/auth/v1/auth/refresh_token',
  body: z.undefined(),
  response: session,
});
