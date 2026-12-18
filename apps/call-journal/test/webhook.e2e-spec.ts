import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
import { ProcStatus } from './../src/generated/prisma/client.js';
import { PrismaService } from './../src/prisma/prisma.service.js';
import {
  createTestDatabase,
  type TestDatabase,
} from './support/test-database.js';

// anonymized fixture only
const callEnd = {
  event: 'CALL_END',
  projectName: 'demo',
  call: {
    id: 1000000001,
    from: '380000000001',
    to: ['4550'],
    direction: 'IN',
    date: '2026-01-15 10:00:00',
    secondsTalk: 5,
  },
};

describe('Webhook (e2e)', () => {
  let app: INestApplication<App>;
  let db: TestDatabase;

  beforeEach(async () => {
    // a file database with the real schema instead of the app's own
    db = await createTestDatabase();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(db.prisma)
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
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

    await expect(db.prisma.call.count()).resolves.toBe(0);
  });

  it('queues a finished call', async () => {
    await send(callEnd).expect(200);

    await expect(db.prisma.call.findMany()).resolves.toMatchObject([
      {
        unitalkCallId: '1000000001',
        phone: '380000000001',
        direction: 'IN',
        operator: '4550',
        startedAt: new Date('2026-01-15T08:00:00Z'),
        durationSec: 5,
        procStatus: ProcStatus.PENDING,
        rawPayload: callEnd,
      },
    ]);
  });

  it('stamps the time the call was received, apart from its own time', async () => {
    const before = Date.now();
    await send(callEnd).expect(200);
    const after = Date.now();

    const [call] = await db.prisma.call.findMany();

    expect(call?.receivedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(call?.receivedAt.getTime()).toBeLessThanOrEqual(after);
  });

  it('keeps unreadable fields empty instead of placeholders (D-19)', async () => {
    await send({ ...callEnd, call: { ...callEnd.call, date: 'x' } }).expect(
      200,
    );

    await expect(db.prisma.call.findMany()).resolves.toMatchObject([
      {
        unitalkCallId: '1000000001',
        procStatus: ProcStatus.FAILED,
        error: 'invalid payload: call.date',
        direction: null,
        startedAt: null,
        phone: null,
        operator: null,
        durationSec: null,
        rawPayload: { call: { date: 'x' } },
      },
    ]);
  });

  it('answers 200 to a repeated webhook without a duplicate (FR-2)', async () => {
    await send(callEnd).expect(200);
    await send(callEnd).expect(200);

    await expect(db.prisma.call.count()).resolves.toBe(1);
  });

  it('ignores a TEST event and the CHECK request', async () => {
    await send({ ...callEnd, event: 'TEST' }).expect(200);
    await send(callEnd, '?event=CHECK').expect(200);

    await expect(db.prisma.call.count()).resolves.toBe(0);
  });

  it.each([
    ['no event', {}],
    ['no call id', { event: 'CALL_END', call: {} }],
  ])('responds 400 to a payload with %s', async (_case, body) => {
    await send(body).expect(400);

    await expect(db.prisma.call.count()).resolves.toBe(0);
  });

  it.each([
    ['an empty number', { from: '' }],
    ['a bad date', { date: 'x' }],
    ['a missing duration', { secondsTalk: undefined }],
    ['an unknown direction', { direction: 'SIDEWAYS' }],
    [
      'no callee on an outgoing call',
      { direction: 'OUT', from: '4550', to: [] },
    ],
  ])('keeps a call with %s as failed', async (_case, override) => {
    await send({ ...callEnd, call: { ...callEnd.call, ...override } }).expect(
      200,
    );

    await expect(db.prisma.call.findMany()).resolves.toMatchObject([
      { unitalkCallId: '1000000001', procStatus: ProcStatus.FAILED },
    ]);
  });

  it('keeps a call that has only an id as failed (invariant 1)', async () => {
    await send({ event: 'CALL_END', call: { id: 1000000001 } }).expect(200);

    await expect(db.prisma.call.findMany()).resolves.toMatchObject([
      {
        unitalkCallId: '1000000001',
        procStatus: ProcStatus.FAILED,
        direction: null,
        phone: null,
        startedAt: null,
      },
    ]);
  });

  it('files an outgoing call under the client, not our extension', async () => {
    await send({
      ...callEnd,
      call: {
        ...callEnd.call,
        direction: 'OUT',
        from: '4550',
        to: ['380000000002'],
      },
    }).expect(200);

    await expect(db.prisma.call.findMany()).resolves.toMatchObject([
      {
        phone: '380000000002',
        direction: 'OUT',
        operator: '4550',
        procStatus: ProcStatus.PENDING,
      },
    ]);
  });

  it.each([
    ['incoming', { direction: 'IN', to: ['1205'] }],
    ['outgoing', { direction: 'OUT', from: '1205', to: ['380000000002'] }],
  ])("does not store another operator's %s call", async (_case, override) => {
    await send({ ...callEnd, call: { ...callEnd.call, ...override } }).expect(
      200,
    );

    await expect(db.prisma.call.count()).resolves.toBe(0);
  });

  it.each([
    ['an empty `to`', { to: [] }],
    ['an unexpected `to` shape', { to: [{ number: '4550' }] }],
  ])('keeps an incoming call with %s as failed', async (_case, override) => {
    await send({ ...callEnd, call: { ...callEnd.call, ...override } }).expect(
      200,
    );

    await expect(db.prisma.call.findMany()).resolves.toMatchObject([
      { procStatus: ProcStatus.FAILED },
    ]);
  });

  it('takes our extension as the operator, not the first one', async () => {
    await send({
      ...callEnd,
      call: { ...callEnd.call, to: ['1205', '4550'] },
    }).expect(200);

    await expect(db.prisma.call.findMany()).resolves.toMatchObject([
      { operator: '4550' },
    ]);
  });

  it('skips a call between colleagues', async () => {
    await send({ ...callEnd, call: { ...callEnd.call, from: '1205' } }).expect(
      200,
    );

    await expect(db.prisma.call.findMany()).resolves.toMatchObject([
      { procStatus: ProcStatus.SKIPPED, error: 'internal call' },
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
