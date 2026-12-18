import type { z } from 'zod';

export interface Endpoint<B extends z.ZodType, R extends z.ZodType> {
  /** Used in error messages and logs; never contains data. */
  name: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  /** For an endpoint without a body use `z.undefined()`. */
  body: B;
  response: R;
  /** The whole round trip; the client's default when absent. */
  timeoutMs?: number;
}

/** Does nothing at runtime; it lets TypeScript infer both schemas. */
export const defineEndpoint = <B extends z.ZodType, R extends z.ZodType>(
  endpoint: Endpoint<B, R>,
): Endpoint<B, R> => endpoint;
