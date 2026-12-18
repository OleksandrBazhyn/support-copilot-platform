import type { z } from 'zod';
import { refreshEndpoint, signInEndpoint } from './auth.js';
import type { Endpoint } from './endpoint.js';
import {
  UspacyAuthError,
  UspacyContractError,
  UspacyUnavailableError,
} from './errors.js';
import { MemoryTokenStore, type TokenStore } from './token-store.js';

/** A token this close to its end is renewed before the request. */
const REFRESH_MARGIN_MS = 60_000;

export interface UspacyClientOptions {
  /** For example `https://company.uspacy.ua`. */
  baseUrl: string;
  email: string;
  password: string;
  /** In memory by default. */
  tokenStore?: TokenStore;
  /** The clock; replaced in tests. */
  now?: () => number;
}

export class UspacyClient {
  private readonly baseUrl: string;
  private readonly credentials: { email: string; password: string };
  private readonly tokenStore: TokenStore;
  private readonly now: () => number;

  constructor(options: UspacyClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.credentials = { email: options.email, password: options.password };
    this.tokenStore = options.tokenStore ?? new MemoryTokenStore();
    this.now = options.now ?? Date.now;
  }

  call<B extends z.ZodType, R extends z.ZodType>(
    endpoint: Endpoint<B, R>,
    body: z.input<B>,
  ): Promise<z.output<R>> {
    return this.send(endpoint, body, () => this.validToken());
  }

  /** A live token: the stored one, a refreshed one, or a new sign-in. */
  private async validToken(): Promise<string> {
    const stored = await this.tokenStore.get();
    if (stored && this.now() < stored.expiresAt - REFRESH_MARGIN_MS) {
      return stored.token;
    }
    if (stored) {
      try {
        return await this.renew(
          refreshEndpoint,
          undefined,
          stored.refreshToken,
        );
      } catch {
        // the old token is dead or Uspacy hiccuped: sign in from scratch,
        // which raises its own error if Uspacy really is unreachable
      }
    }
    return this.renew(signInEndpoint, this.credentials);
  }

  private async renew<
    B extends z.ZodType,
    R extends typeof signInEndpoint.response,
  >(
    endpoint: Endpoint<B, R>,
    body: z.input<B>,
    bearer?: string,
  ): Promise<string> {
    const session = await this.send(
      endpoint,
      body,
      bearer === undefined ? undefined : () => Promise.resolve(bearer),
    );
    await this.tokenStore.set({
      token: session.jwt,
      refreshToken: session.refreshToken,
      expiresAt: this.now() + session.expireInSeconds * 1000,
    });
    return session.jwt;
  }

  /** One HTTP round trip: no token logic, only the status-to-error mapping. */
  private async send<B extends z.ZodType, R extends z.ZodType>(
    endpoint: Endpoint<B, R>,
    body: z.input<B>,
    bearer?: () => Promise<string>,
  ): Promise<z.output<R>> {
    const { name } = endpoint;

    const request = endpoint.body.safeParse(body);
    if (!request.success) {
      throw new UspacyContractError(
        name,
        `request does not match the schema at: ${paths(request.error)}`,
      );
    }

    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (bearer) {
      headers.authorization = `Bearer ${await bearer()}`;
    }

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${endpoint.path}`, {
        method: endpoint.method,
        headers,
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
