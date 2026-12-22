import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { UspacyClient } from '@support-copilot/uspacy-client';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { FIXTURE_KEYS } from './support/fixture-keys.js';
import { DEALS, FakeUspacy, FIXTURE_JWT } from './support/fake-uspacy.js';

const KEY = FIXTURE_KEYS.n8n;
const PASSWORD = 'fixture-uspacy-password';
const SECRETS = [KEY, PASSWORD, FIXTURE_JWT];

describe('GET /deals/created-count (e2e, fake Uspacy)', () => {
  let app: NestExpressApplication;
  let uspacy: FakeUspacy;
  let logged: string[];

  const total = (count: number) => {
    uspacy.replies[DEALS] = {
      status: 200,
      body: JSON.stringify({
        data: [{ id: 1, title: 'Угода', owner: 7, created_at: 1 }],
        links: {},
        meta: { total: count, per_page: 1 },
      }),
    };
  };
  const ask = (query: string, key: string | null = KEY) => {
    const call = request(app.getHttpServer()).get(
      `/deals/created-count${query}`,
    );
    return key ? call.set('x-api-key', key) : call;
  };

  beforeEach(async () => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args) => {
        logged.push(args.map(String).join(' '));
      });
    }
    uspacy = new FakeUspacy();
    const baseUrl = await uspacy.start();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(UspacyClient)
      .useValue(
        new UspacyClient({
          baseUrl,
          email: 'gateway@example.test',
          password: PASSWORD,
        }),
      )
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      bodyParser: false,
    });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
    await uspacy.stop();
    const text = logged.join('\n');
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });

  it('answers 401 without a key and does not ask Uspacy', async () => {
    const response = await ask('?date=2026-12-22', null);

    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: 'unauthorized' });
    expect(uspacy.to(DEALS)).toHaveLength(0);
  });

  it('counts the deals of the configured owner created on a Kyiv day', async () => {
    total(3);

    const response = await ask('?date=2026-12-22');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ date: '2026-12-22', count: 3 });
    // nothing of a deal leaves the gateway
    expect(response.text).not.toMatch(/Угода|owner|title/);
    for (const secret of SECRETS) expect(response.text).not.toContain(secret);

    const [asked] = uspacy.to(DEALS);
    const q = new URL(asked!.url!, 'http://x').searchParams;
    expect(asked!.authorization).toBe(`Bearer ${FIXTURE_JWT}`);
    expect(q.get('filters[filters][0][field]')).toBe('owner');
    expect(q.get('filters[filters][0][values][0]')).toBe('7');
    expect(q.get('filters[filters][1][values][0][from]')).toBe(
      String(Date.UTC(2026, 11, 21, 22) / 1000),
    );
    expect(q.get('filters[filters][1][values][0][to]')).toBe(
      String(Date.UTC(2026, 11, 22, 21, 59, 59) / 1000),
    );
  });

  it('answers 0 for a day without deals', async () => {
    total(0);

    const response = await ask('?date=2026-12-20');

    expect(response.body).toEqual({ date: '2026-12-20', count: 0 });
  });

  it.each([
    ['no date', ''],
    ['an empty date', '?date='],
    ['a wrong format', '?date=22.12.2026'],
    ['a day that does not exist', '?date=2026-02-30'],
    ['a date with a time', '?date=2026-12-22T10:00:00Z'],
    ['two dates', '?date=2026-12-22&date=2026-12-23'],
    ['an unknown parameter', '?date=2026-12-22&owner=1'],
  ])('answers 400 for %s, without asking Uspacy', async (_name, query) => {
    const response = await ask(query);

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'bad_request' });
    expect(uspacy.to(DEALS)).toHaveLength(0);
  });

  it('answers 502 uspacy_contract when the answer has no total', async () => {
    uspacy.replies[DEALS] = { status: 200, body: JSON.stringify({ data: [] }) };

    const response = await ask('?date=2026-12-22');

    expect(response.status).toBe(502);
    expect(response.body).toEqual({ error: 'uspacy_contract' });
  });

  it('answers 503 uspacy_unavailable when Uspacy fails', async () => {
    uspacy.replies[DEALS] = { status: 500, body: '' };

    const response = await ask('?date=2026-12-22');

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: 'uspacy_unavailable' });
  });
});
