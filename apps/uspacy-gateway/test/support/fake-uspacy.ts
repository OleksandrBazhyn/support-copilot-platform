import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export const SIGN_IN = '/auth/v1/auth/sign_in';
export const TRANSCRIBE = '/ai-backend/v1/transcribe/';
export const HEALTH = '/crm/v1/field_types';
export const SEARCH = '/search/v1/search';
export const contactCompaniesPath = (id: number) =>
  `/crm/v1/entities/contacts/${id}/related/companies/`;
export const DEALS = '/crm/v1/entities/deals/';
export const leadPath = (id: number) => `/gateway/v1/leads/${id}`;
export const companyCardPath = (id: number) => `/gateway/v1/companies/${id}`;

export interface Received {
  method?: string;
  url?: string;
  authorization?: string;
  body: string;
}

export interface Reply {
  status: number;
  body: string;
  delayMs?: number;
}

export const FIXTURE_JWT = 'fixture-jwt-token';
export const FIXTURE_TRANSCRIPT = '<p>fixture <b>transcript</b></p>';

const defaults = (): Record<string, Reply> => ({
  [SIGN_IN]: {
    status: 200,
    body: JSON.stringify({
      jwt: FIXTURE_JWT,
      refreshToken: 'fixture-refresh-token',
      expireInSeconds: 3600,
    }),
  },
  [HEALTH]: { status: 200, body: '[]' },
  [TRANSCRIBE]: {
    status: 200,
    body: JSON.stringify({ transcript: FIXTURE_TRANSCRIPT }),
  },
});

// replies are keyed by path: the query string (a phone, say) is not part of it
const pathOf = (url = ''): string => url.split('?')[0]!;

/** A stand-in for Uspacy on a local port: it records what it was asked. */
export class FakeUspacy {
  requests: Received[] = [];
  replies = defaults();
  private server: Server | undefined;

  to(path: string): Received[] {
    return this.requests.filter((request) => pathOf(request.url) === path);
  }

  async start(): Promise<string> {
    this.server = createServer((request, response) => {
      const received: Received = {
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization,
        body: '',
      };
      this.requests.push(received);
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => (received.body += chunk));
      request.on('end', () => {
        const reply = this.replies[pathOf(request.url)] ?? {
          status: 404,
          body: '',
        };
        setTimeout(
          () => response.writeHead(reply.status).end(reply.body),
          reply.delayMs ?? 0,
        );
      });
    });
    await new Promise<void>((done) =>
      this.server!.listen(0, '127.0.0.1', done),
    );
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
}
