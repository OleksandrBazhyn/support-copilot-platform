import type { z } from 'zod';
import type { Endpoint } from './endpoint.js';
import {
  UspacyAuthError,
  UspacyContractError,
  UspacyUnavailableError,
} from './errors.js';

export interface UspacyClientOptions {
  /** For example `https://company.uspacy.ua`. */
  baseUrl: string;
}

export class UspacyClient {
  private readonly baseUrl: string;

  constructor(options: UspacyClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
  }

  async call<B extends z.ZodType, R extends z.ZodType>(
    endpoint: Endpoint<B, R>,
    body: z.input<B>,
  ): Promise<z.output<R>> {
    const { name } = endpoint;

    const request = endpoint.body.safeParse(body);
    if (!request.success) {
      throw new UspacyContractError(
        name,
        `request does not match the schema at: ${paths(request.error)}`,
      );
    }

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${endpoint.path}`, {
        method: endpoint.method,
        headers: { 'content-type': 'application/json' },
        body:
          request.data === undefined ? undefined : JSON.stringify(request.data),
      });
    } catch (cause) {
      throw new UspacyUnavailableError(name, 'request failed', { cause });
    }

    if (!response.ok) {
      // the body is never read (it may hold data), only released
      await response.body?.cancel();
      throw errorForStatus(name, response.status);
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new UspacyContractError(name, 'response is not JSON');
    }

    const result = endpoint.response.safeParse(json);
    if (!result.success) {
      throw new UspacyContractError(
        name,
        `response does not match the schema at: ${paths(result.error)}`,
      );
    }
    return result.data;
  }
}

const errorForStatus = (name: string, status: number): Error => {
  if (status === 401 || status === 403) {
    return new UspacyAuthError(name, status);
  }
  if (status === 429 || status >= 500) {
    return new UspacyUnavailableError(name, `status ${status}`);
  }
  return new UspacyContractError(name, `status ${status}`, status);
};

// only the paths: a Zod message may quote the received value
const paths = (error: z.ZodError): string =>
  error.issues.map((issue) => issue.path.join('.') || '(root)').join(', ');
