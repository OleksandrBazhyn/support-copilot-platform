import { z } from 'zod';
import type { CompaniesProvider } from './companies.provider.js';
import type { CompanyOption } from './llm.provider.js';
import {
  CompaniesUnavailableError,
  ProcessingError,
} from './processing.errors.js';

// The gateway answers from Uspacy, a few requests at most: tens of seconds,
// not the 13 minutes of a transcription. fetch is enough here (its 5 minutes
// without headers are never reached).
const TIMEOUT_MS = 40 * 1000;

// the form of the answer (D-61): anything else is an unexpected answer
const answerSchema = z.object({
  companies: z
    .array(
      z.object({
        title: z.string(),
        edrpou: z
          .string()
          .regex(/^(\d{8}|\d{10})$/)
          .nullable(),
      }),
    )
    .max(20),
  source: z.enum(['contact', 'company', 'lead', 'none']),
});

// the code is read only to choose an error: nothing the gateway sends can end
// up in our messages
const ERROR_CODES = [
  'unauthorized',
  'bad_request',
  'uspacy_unavailable',
  'uspacy_auth',
  'uspacy_contract',
] as const;
type ErrorCode = (typeof ERROR_CODES)[number];

// a path prefix of the base is kept, a query is dropped
const endpointOf = (base: string): URL => {
  const url = URL.parse(base);
  if (!url || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('the gateway URL must be an http or https address');
  }
  // fetch would refuse it at the first call; say so at the start
  if (url.username || url.password) {
    throw new Error('the gateway URL must not hold a user name or password');
  }
  url.search = '';
  url.hash = '';
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/companies-by-phone`;
  return url;
};

export interface GatewayCompaniesOptions {
  /** For example `http://uspacy-gateway:3001`. */
  url: string;
  /** The consumer's key, without its name. */
  key: string;
  timeoutMs?: number;
}

// The messages are stored and logged: no phone, name or code in them.
export class GatewayCompaniesProvider implements CompaniesProvider {
  private readonly endpoint: URL;
  private readonly timeoutMs: number;

  constructor(private readonly options: GatewayCompaniesOptions) {
    this.endpoint = endpointOf(options.url);
    if (!/^[A-Za-z0-9_-]+$/.test(options.key)) {
      throw new Error('the gateway key must be A-Z, a-z, 0-9, _ or -');
    }
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  }

  async companiesByPhone(phone: string): Promise<CompanyOption[]> {
    const { status, body } = await this.post(phone);
    if (status === 200) return this.companiesOf(body);
    throw this.errorFor(status, body);
  }

  private companiesOf(body: string): CompanyOption[] {
    try {
      return answerSchema.parse(JSON.parse(body)).companies;
    } catch {
      // a parser message may quote the answer
      throw new ProcessingError('gateway: unexpected answer');
    }
  }

  // Unavailable waits without an attempt (D-11); a rejected key is a setup
  // fault of ours that the owner fixes, so the call waits as well; a login
  // Uspacy refused or a changed Uspacy answer count as attempts (D-62).
  private errorFor(status: number, body: string): ProcessingError {
    const code = this.codeOf(body);
    if (code === 'unauthorized' || status === 401) {
      return new CompaniesUnavailableError('gateway: consumer key rejected');
    }
    if (code === 'uspacy_auth') {
      return new ProcessingError('gateway: uspacy rejected its login');
    }
    if (code === 'uspacy_contract') {
      return new ProcessingError('gateway: uspacy answered unexpectedly');
    }
    // 502 and 504 without a code of ours come from something in front of the
    // gateway while it restarts: an outage
    if (code === 'uspacy_unavailable' || [502, 503, 504].includes(status)) {
      return new CompaniesUnavailableError('gateway: uspacy unavailable');
    }
    return new ProcessingError(`gateway: HTTP ${status}`);
  }

  private codeOf(body: string): ErrorCode | undefined {
    try {
      const { error } = z.object({ error: z.string() }).parse(JSON.parse(body));
      return ERROR_CODES.find((code) => code === error);
    } catch {
      return undefined;
    }
  }

  private async post(phone: string): Promise<{ status: number; body: string }> {
    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.options.key,
        },
        body: JSON.stringify({ phone }),
        redirect: 'error',
        // the whole round trip, the body included
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      return { status: response.status, body: await response.text() };
    } catch (error) {
      // the text of a network error may name the address
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      throw new CompaniesUnavailableError(
        timedOut
          ? `gateway: no answer in ${this.timeoutMs} ms`
          : 'gateway: unreachable',
      );
    }
  }
}
