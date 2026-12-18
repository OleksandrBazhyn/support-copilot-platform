import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { UspacyClient } from '@support-copilot/uspacy-client';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import {
  FakeUspacy,
  FIXTURE_JWT,
  HEALTH,
  SIGN_IN,
} from './support/fake-uspacy.js';

const PASSWORD = 'fixture-uspacy-password';

describe('GET /health (e2e, fake Uspacy)', () => {
  let app: NestExpressApplication;
  let uspacy: FakeUspacy;

  const health = () => request(app.getHttpServer()).get('/health');

  // one app per test: the answer is cached, and so is the Uspacy session
  beforeEach(async () => {
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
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
  });

  it('answers 200 ok without a key, after a real request to Uspacy', async () => {
    const response = await health();

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
    expect(uspacy.to(HEALTH)).toHaveLength(1);
    expect(uspacy.to(HEALTH)[0]!.authorization).toBe(`Bearer ${FIXTURE_JWT}`);
  });

  it('ignores a wrong key: the route takes none', async () => {
    const response = await health().set('x-api-key', 'not-a-real-key');

    expect(response.status).toBe(200);
  });

  it.each([500, 503, 429])(
    'answers 503 unavailable when Uspacy answers %i',
    async (status) => {
      uspacy.replies[HEALTH] = { status, body: '' };

      const response = await health();

      expect(response.status).toBe(503);
      expect(response.body).toEqual({ status: 'unavailable' });
    },
  );

  it('answers 503 unavailable when Uspacy cannot be reached', async () => {
    await uspacy.stop();

    const response = await health();

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ status: 'unavailable' });
  });

  it('answers 503 auth_failed when the login of the gateway is rejected', async () => {
    uspacy.replies[SIGN_IN] = { status: 401, body: '' };

    const response = await health();

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ status: 'auth_failed' });
  });

  it('holds one word and no secret, whatever failed', async () => {
    uspacy.replies[SIGN_IN] = { status: 401, body: '' };

    const response = await health();

    expect(Object.keys(response.body)).toEqual(['status']);
    expect(response.text).not.toContain(PASSWORD);
    expect(response.text).not.toContain('sign_in');
  });

  it('asks Uspacy once for requests that arrive together', async () => {
    uspacy.replies[HEALTH] = { status: 200, body: '[]', delayMs: 100 };

    await Promise.all([health(), health(), health()]);

    expect(uspacy.to(HEALTH)).toHaveLength(1);
  });

  it('leaves the other routes closed', async () => {
    const response = await request(app.getHttpServer()).post('/transcribe');

    expect(response.status).toBe(401);
  });
});
