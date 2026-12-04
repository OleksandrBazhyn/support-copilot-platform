import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { Repository } from 'typeorm';
import { AppModule } from './../src/app.module.js';
import { Call, ProcStatus } from './../src/calls/call.entity.js';

// anonymized fixture only
const callEnd = {
  event: 'CALL_END',
  projectName: 'demo',
  call: {
    id: 1000000001,
    from: '380000000001',
    to: ['4550'],
    date: '2026-01-15 10:00:00',
    secondsTalk: 5,
  },
};

describe('Webhook (e2e)', () => {
  let app: INestApplication<App>;
  let calls: Repository<Call>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    calls = app.get(getRepositoryToken(Call));
  });

  afterEach(async () => {
    await app.close();
  });

  const send = (body: object, query = '') =>
    request(app.getHttpServer())
      .post(`/webhook/unitalk/${process.env.WEBHOOK_TOKEN}${query}`)
      .send(body);

  it('responds 404 to a wrong token and stores nothing', async () => {
    await request(app.getHttpServer())
      .post('/webhook/unitalk/invalid-token')
      .send(callEnd)
      .expect(404);

    await expect(calls.count()).resolves.toBe(0);
  });

  it('queues a finished call', async () => {
    await send(callEnd).expect(200);

    await expect(calls.find()).resolves.toMatchObject([
      {
        unitalkCallId: '1000000001',
        phone: '380000000001',
        startedAt: new Date('2026-01-15T08:00:00Z'),
        durationSec: 5,
        procStatus: ProcStatus.PENDING,
        rawPayload: callEnd,
      },
    ]);
  });

  it('answers 200 to a repeated webhook without a duplicate (FR-2)', async () => {
    await send(callEnd).expect(200);
    await send(callEnd).expect(200);

    await expect(calls.count()).resolves.toBe(1);
  });

  it('ignores a TEST event and the CHECK request', async () => {
    await send({ ...callEnd, event: 'TEST' }).expect(200);
    await send(callEnd, '?event=CHECK').expect(200);

    await expect(calls.count()).resolves.toBe(0);
  });

  it.each([
    ['no event', {}],
    ['no call id', { event: 'CALL_END', call: {} }],
  ])('responds 400 to a payload with %s', async (_case, body) => {
    await send(body).expect(400);

    await expect(calls.count()).resolves.toBe(0);
  });

  it.each([
    ['an empty number', { from: '' }],
    ['a bad date', { date: 'x' }],
    ['a missing duration', { secondsTalk: undefined }],
  ])('keeps a call with %s as failed', async (_case, override) => {
    await send({ ...callEnd, call: { ...callEnd.call, ...override } }).expect(
      200,
    );

    await expect(calls.find()).resolves.toMatchObject([
      { unitalkCallId: '1000000001', procStatus: ProcStatus.FAILED },
    ]);
  });

  it('skips an outgoing call until its format is verified', async () => {
    await send({
      ...callEnd,
      call: { ...callEnd.call, direction: 'OUT' },
    }).expect(200);

    await expect(calls.find()).resolves.toMatchObject([
      { procStatus: ProcStatus.SKIPPED },
    ]);
  });

  it('hides the endpoint: a wrong token looks like an unknown route', async () => {
    const server = app.getHttpServer();
    const wrongToken = await request(server).post('/webhook/unitalk/abc');
    const noRoute = await request(server).post('/webhook/unknown/abc');

    expect(wrongToken.status).toBe(noRoute.status);
    expect(wrongToken.body).toEqual({
      ...noRoute.body,
      message: 'Cannot POST /webhook/unitalk/abc',
    });
  });
});
