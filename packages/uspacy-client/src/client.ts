import type { z } from 'zod';
import { refreshEndpoint, signInEndpoint } from './auth.js';
import { healthEndpoint, type UspacyHealth } from './health.js';
import type { Endpoint } from './endpoint.js';
import {
  UspacyAuthError,
  UspacyContractError,
  UspacyUnavailableError,
} from './errors.js';
import {
  MemoryTokenStore,
  type StoredToken,
  type TokenStore,
} from './token-store.js';
import { sendHttp, type HttpResponse } from './transport.js';

/** A token this close to its end is renewed before the request. */
const REFRESH_MARGIN_MS = 60_000;

const DEFAULT_TIMEOUT_MS = 30_000;

export interface UspacyClientOptions {
  /** For example `https://company.uspacy.ua`. */
  baseUrl: string;
  email: string;
  password: string;
  /** In memory by default. */
  tokenStore?: TokenStore;
  /** For endpoints without their own `timeoutMs`. */
  timeoutMs?: number;
  /** The clock; replaced in tests. */
  now?: () => number;
}

export class UspacyClient {
  private readonly baseUrl: string;
  private readonly credentials: { email: string; password: string };
  private readonly tokenStore: TokenStore;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  /** The renewal in flight: concurrent calls wait for it instead of starting their own. */
  private renewing: Promise<string> | undefined;

  constructor(options: UspacyClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.credentials = { email: options.email, password: options.password };
    this.tokenStore = options.tokenStore ?? new MemoryTokenStore();
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async call<B extends z.ZodType, R extends z.ZodType>(
    endpoint: Endpoint<B, R>,
    body: z.input<B>,
  ): Promise<z.output<R>> {
    // the token of the first attempt, to tell which one Uspacy rejected
    const first: { token?: string } = {};
    try {
      return await this.send(endpoint, body, async () => {
        first.token = await this.validToken();
        return first.token;
      });
    } catch (error) {
      // 401 from this very endpoint (not from sign-in): the token died before
      // its time. One more try with a renewed token; a second 401 is final.
      const rejected =
        error instanceof UspacyAuthError &&
        error.status === 401 &&
        error.endpoint === endpoint.name;
      if (!rejected || first.token === undefined) throw error;
    }
    return this.send(endpoint, body, () => this.validToken(first.token));
  }

  /**
   * Is Uspacy usable right now? Makes a real authorized request (a cached
   * token proves nothing) and never throws.
   */
  async health(): Promise<UspacyHealth> {
    try {
      await this.call(healthEndpoint, undefined);
      return { status: 'ok' };
    } catch (error) {
      if (error instanceof UspacyAuthError) {
        return { status: 'auth_failed', detail: error.message };
      }
      if (
        error instanceof UspacyUnavailableError ||
        error instanceof UspacyContractError
      ) {
        return { status: 'unavailable', detail: error.message };
      }
      // not ours (a broken token store, say): its text could hold anything
      return { status: 'unavailable', detail: 'unexpected error' };
    }
  }

  /**
   * A live token: the stored one, a refreshed one, or a new sign-in.
   * `rejected` is a token Uspacy just refused: it is not live, whatever its
   * expiry says.
   */
  private async validToken(rejected?: string): Promise<string> {
    const stored = await this.tokenStore.get();
    if (
      stored &&
      stored.token !== rejected &&
      this.now() < stored.expiresAt - REFRESH_MARGIN_MS
    ) {
      return stored.token;
    }
    // no await between the check above and this line: calls that need a new
    // token at the same time all share one renewal
    this.renewing ??= this.renewal(stored).finally(() => {
      this.renewing = undefined;
    });
    return this.renewing;
  }

  private async renewal(stored: StoredToken | undefined): Promise<string> {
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

    const timeoutMs = endpoint.timeoutMs ?? this.timeoutMs;
    const signal = AbortSignal.timeout(timeoutMs);
    const timedOut = () =>
      new UspacyUnavailableError(name, `timed out after ${timeoutMs} ms`);

    let response: HttpResponse;
    try {
      response = await sendHttp(new URL(`${this.baseUrl}${endpoint.path}`), {
        method: endpoint.method,
        headers,
        body:
          request.data === undefined ? undefined : JSON.stringify(request.data),
        signal,
      });
    } catch (cause) {
      throw signal.aborted
        ? timedOut()
        : new UspacyUnavailableError(name, 'request failed', { cause });
    }

    // the body of a failed answer is read, but never looked at: it may hold data
    if (response.status < 200 || response.status >= 300) {
      throw errorForStatus(name, response.status);
    }

    // a DELETE answers 204 with no body; that is `undefined`, not bad JSON
    let json: unknown;
    if (response.body.trim() !== '') {
      try {
        json = JSON.parse(response.body);
      } catch {
        throw new UspacyContractError(name, 'response is not JSON');
      }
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
