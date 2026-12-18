import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { UspacyClient } from '@support-copilot/uspacy-client';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp, MAX_BODY } from '../src/app.setup.js';
import { FIXTURE_KEYS } from './support/fixture-keys.js';
import {
  FakeUspacy,
  FIXTURE_JWT,
  FIXTURE_TRANSCRIPT,
  SIGN_IN,
  TRANSCRIBE,
} from './support/fake-uspacy.js';

const KEY = FIXTURE_KEYS.n8n;
const PASSWORD = 'fixture-uspacy-password';
// every part of it is a secret: the host path, the signature
const LINK =
  'https://audio.example.test/records/fixture-1.mp3?sig=fixture-signature';
const SECRETS = [
  LINK,
  'fixture-1.mp3',
  'fixture-signature',
  KEY,
  PASSWORD,
  FIXTURE_JWT,
];

describe('POST /transcribe (e2e, fake Uspacy)', () => {
  let app: NestExpressApplication;
  let uspacy: FakeUspacy;
  let logged: string[];

  const transcribe = (body: unknown = { audio_url: LINK }) =>
    request(app.getHttpServer())
      .post('/transcribe')
      .set('x-api-key', KEY)
      .send(body as object);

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
    // whatever happened in the test, no secret reached a log
    const text = logged.join('\n');
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });

  // an answer holds `error` and nothing else, and no secret
  const expectOnlyError = (response: request.Response, error: string) => {
    expect(response.body).toEqual({ error });
    for (const secret of SECRETS) expect(response.text).not.toContain(secret);
  };

  it('returns the transcript as Uspacy gave it, passing the checked link on', async () => {
    const response = await transcribe();

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ transcript: FIXTURE_TRANSCRIPT });
    expect(JSON.parse(uspacy.to(TRANSCRIBE)[0]!.body)).toEqual({
      audio_url: LINK,
    });
    expect(uspacy.to(TRANSCRIBE)[0]!.authorization).toBe(
      `Bearer ${FIXTURE_JWT}`,
    );
  });

  it('signs in once for requests that arrive together: one Uspacy session', async () => {
    uspacy.replies[SIGN_IN]!.delayMs = 100;

    const responses = await Promise.all([
      transcribe(),
      transcribe(),
      transcribe(),
    ]);

    expect(responses.map((response) => response.status)).toEqual([
      200, 200, 200,
    ]);
    expect(uspacy.to(SIGN_IN)).toHaveLength(1);
  });

  it('answers 401 without a key and does not call Uspacy', async () => {
    const response = await request(app.getHttpServer())
      .post('/transcribe')
      .send({ audio_url: LINK });

    expect(response.status).toBe(401);
    expectOnlyError(response, 'unauthorized');
    expect(uspacy.requests).toHaveLength(0);
  });

  describe('a link it must not pass on', () => {
    it.each([
      ['another host', { audio_url: 'https://evil.example.test/a.mp3' }],
      ['http', { audio_url: 'http://audio.example.test/a.mp3' }],
      ['credentials', { audio_url: 'https://u:p@audio.example.test/a.mp3' }],
      ['no audio_url', {}],
      ['not a string', { audio_url: 42 }],
    ])(
      'answers 400 for %s, and Uspacy is not called at all',
      async (_, body) => {
        const response = await transcribe(body);

        expect(response.status).toBe(400);
        expectOnlyError(response, 'invalid_audio_url');
        expect(uspacy.requests).toHaveLength(0);
      },
    );

    it('answers 400 for a request without a body', async () => {
      const response = await request(app.getHttpServer())
        .post('/transcribe')
        .set('x-api-key', KEY);

      expect(response.status).toBe(400);
      expectOnlyError(response, 'invalid_audio_url');
    });
  });

  describe('when Uspacy fails', () => {
    it.each([500, 503, 429])(
      'answers 503 uspacy_unavailable on its %i',
      async (status) => {
        uspacy.replies[TRANSCRIBE] = { status, body: '' };

        const response = await transcribe();

        expect(response.status).toBe(503);
        expectOnlyError(response, 'uspacy_unavailable');
      },
    );

    it('answers 503 uspacy_unavailable when Uspacy cannot be reached', async () => {
      await uspacy.stop();

      const response = await transcribe();

      expect(response.status).toBe(503);
      expectOnlyError(response, 'uspacy_unavailable');
    });

    it('answers 502 uspacy_auth when the login of the gateway is rejected', async () => {
      uspacy.replies[SIGN_IN] = { status: 401, body: '' };

      const response = await transcribe();

      expect(response.status).toBe(502);
      expectOnlyError(response, 'uspacy_auth');
      expect(uspacy.to(TRANSCRIBE)).toHaveLength(0);
    });

    it('answers 502 uspacy_contract when the answer has another shape', async () => {
      uspacy.replies[TRANSCRIBE] = { status: 200, body: '{"text":"x"}' };

      const response = await transcribe();

      expect(response.status).toBe(502);
      expectOnlyError(response, 'uspacy_contract');
    });
  });

  describe('a request that is not right', () => {
    it('answers 400 bad_request for broken JSON, without quoting it', async () => {
      const response = await request(app.getHttpServer())
        .post('/transcribe')
        .set('x-api-key', KEY)
        .set('content-type', 'application/json')
        .send(`{"audio_url": "${LINK}`);

      expect(response.status).toBe(400);
      expectOnlyError(response, 'bad_request');
    });

    it('answers 413 payload_too_large above the limit, before the key is checked', async () => {
      const response = await request(app.getHttpServer())
        .post('/transcribe')
        .send({ audio_url: 'x'.repeat(Number.parseInt(MAX_BODY, 10) * 1024) });

      expect(response.status).toBe(413);
      expectOnlyError(response, 'payload_too_large');
    });

    it('answers 404 not_found for a path that does not exist, with or without a key', async () => {
      const without = await request(app.getHttpServer()).get('/nothing-here');
      const withKey = await request(app.getHttpServer())
        .get('/nothing-here')
        .set('x-api-key', KEY);

      expect([without.status, withKey.status]).toEqual([404, 404]);
      expectOnlyError(without, 'not_found');
      expectOnlyError(withKey, 'not_found');
    });
  });

  it('logs who asked and what happened, never the link', async () => {
    uspacy.replies[TRANSCRIBE] = { status: 503, body: '' };

    await transcribe();

    expect(logged).toContainEqual(
      expect.stringContaining('n8n: POST /transcribe -> uspacy_unavailable'),
    );
  });
});
