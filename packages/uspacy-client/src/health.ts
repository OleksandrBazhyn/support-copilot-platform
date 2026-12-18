import { z } from 'zod';
import { defineEndpoint } from './endpoint.js';

export interface UspacyHealth {
  /**
   * - `ok`: Uspacy answered a real authorized request;
   * - `unavailable`: network, 5xx, 429, timeout, or an answer that breaks
   *   the endpoint's contract;
   * - `auth_failed`: the credentials are not accepted.
   */
  status: 'ok' | 'unavailable' | 'auth_failed';
  /** Safe to log: the endpoint name and a status, never data or a token. */
  detail?: string;
}

// A static reference list without ids, taken from the Python client; not yet
// checked against the live API. Only "it answered with JSON" matters here, so
// the body is not parsed.
export const healthEndpoint = defineEndpoint({
  name: 'health',
  method: 'GET',
  path: '/crm/v1/field_types',
  body: z.undefined(),
  response: z.unknown(),
  timeoutMs: 10_000,
});
