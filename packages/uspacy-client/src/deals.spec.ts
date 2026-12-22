import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { UspacyClient } from './client.js';
import { UspacyContractError } from './errors.js';
import { createdDealsCountEndpoint } from './deals.js';

describe('createdDealsCountEndpoint', () => {
  let server: Server;
  let uspacy: UspacyClient;
  let urls: string[];
  let reply: { status: number; body: unknown };

  beforeEach(async () => {
    urls = [];
    reply = { status: 200, body: {} };
    server = createServer((request, response) => {
      urls.push(`${request.method} ${request.url}`);
      response.writeHead(reply.status).end(JSON.stringify(reply.body));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    uspacy = new UspacyClient({
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      email: 'a@example.test',
      password: 'fixture',
      // a stored token: no sign-in round trip in these tests
      tokenStore: {
        get: () =>
          Promise.resolve({
            token: 't',
            refreshToken: 'r',
            expiresAt: Date.now() + 3_600_000,
          }),
        set: () => Promise.resolve(),
      },
    });
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });

  it('asks for the deals of one owner created in a time range and reads the total', async () => {
    reply.body = { data: [{ id: 1, title: 'x' }], meta: { total: 4, to: 1 } };

    const result = await uspacy.call(
      createdDealsCountEndpoint(7, 1_000, 2_000),
      undefined,
    );

    expect(result).toEqual({ meta: { total: 4 } });
    expect(urls).toHaveLength(1);
    const [method, target] = urls[0]!.split(' ') as [string, string];
    const url = new URL(target, 'http://x');
    expect(method).toBe('GET');
    expect(url.pathname).toBe('/crm/v1/entities/deals/');
    const q = url.searchParams;
    expect(q.get('page')).toBe('1');
    expect(q.get('list')).toBe('1');
    expect(q.get('filters[condition]')).toBe('and');
    expect(q.get('filters[filters][0][field]')).toBe('owner');
    expect(q.get('filters[filters][0][operator]')).toBe('eq');
    expect(q.get('filters[filters][0][values][0]')).toBe('7');
    expect(q.get('filters[filters][1][field]')).toBe('created_at');
    expect(q.get('filters[filters][1][operator]')).toBe('gte-lte');
    expect(q.get('filters[filters][1][values][0][from]')).toBe('1000');
    expect(q.get('filters[filters][1][values][0][to]')).toBe('2000');
  });

  it('fails with a contract error when the total is missing', async () => {
    reply.body = { data: [] };

    await expect(
      uspacy.call(createdDealsCountEndpoint(7, 1, 2), undefined),
    ).rejects.toBeInstanceOf(UspacyContractError);
  });
});
