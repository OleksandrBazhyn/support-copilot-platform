import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
import { PrismaService } from './../src/prisma/prisma.service.js';
import {
  createTestDatabase,
  type TestDatabase,
} from './support/test-database.js';

const KEY = process.env.N8N_API_KEY as string;
// fixtures only: if one of them shows up in an answer, the test fails
const PHONE = '380000000001';
const LINK = 'https://api.unitalk.cloud/secret-recording';

describe('call events API (e2e, D-86)', () => {
  let app: INestApplication<App>;
  let db: TestDatabase;

  beforeEach(async () => {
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
    vi.useRealTimers();
    await app.close();
    await db.cleanup();
  });

  const get = (path: string) =>
    request(app.getHttpServer()).get(path).set('X-API-Key', KEY);

  let n = 0;
  const call = (
    extra: Partial<Parameters<typeof db.prisma.call.create>[0]['data']> = {},
  ) =>
    db.prisma.call.create({
      data: {
        unitalkCallId: `30000000${++n}`,
        rawPayload: { call: { link: LINK } },
        phone: PHONE,
        operator: '4550',
        startedAt: new Date('2026-01-15T10:00:00Z'),
        durationSec: 42,
        ...extra,
      },
    });

  const event = (
    callId: number,
    at: string,
    toStatus: 'PENDING' | 'TRANSCRIBING' | 'FAILED' | 'DONE',
    extra: { fromStatus?: 'PENDING' | 'TRANSCRIBING'; detail?: string } = {},
  ) =>
    db.prisma.callEvent.create({
      data: {
        callId,
        at: new Date(at),
        toStatus,
        attempt: 0,
        fromStatus: extra.fromStatus ?? null,
        detail: extra.detail ?? null,
      },
    });

  describe('GET /api/calls/:id/events', () => {
    it('rejects a request without a key', async () => {
      const row = await call();

      await request(app.getHttpServer())
        .get(`/api/calls/${row.id}/events`)
        .expect(401, { error: 'unauthorized' });
    });

    it.each(['abc', '0', '-1', '1.5', '1e3'])(
      'rejects the id %s',
      async (id) => {
        await get(`/api/calls/${id}/events`).expect(400);
      },
    );

    it('answers 404 for a call that does not exist', async () => {
      await get('/api/calls/999/events').expect(404, { error: 'not found' });
    });

    it('gives the state of the call and its events in order', async () => {
      const row = await call({
        procStatus: 'FAILED',
        attempts: 3,
        error: 'invalid answer',
      });
      await event(row.id, '2026-01-15T10:00:00Z', 'PENDING');
      await event(row.id, '2026-01-15T10:01:00Z', 'TRANSCRIBING', {
        fromStatus: 'PENDING',
      });
      await event(row.id, '2026-01-15T10:02:00Z', 'FAILED', {
        fromStatus: 'TRANSCRIBING',
        detail: 'invalid answer',
      });

      const response = await get(`/api/calls/${row.id}/events`).expect(200);

      expect(response.body).toEqual({
        call: {
          id: row.id,
          unitalkCallId: row.unitalkCallId,
          status: 'FAILED',
          attempts: 3,
          startedAt: '2026-01-15T10:00:00.000Z',
          durationSec: 42,
          nextAttemptAt: null,
          error: 'invalid answer',
          ticketId: null,
        },
        events: [
          {
            at: '2026-01-15T10:00:00.000Z',
            from: null,
            to: 'PENDING',
            attempt: 0,
            detail: null,
          },
          {
            at: '2026-01-15T10:01:00.000Z',
            from: 'PENDING',
            to: 'TRANSCRIBING',
            attempt: 0,
            detail: null,
          },
          {
            at: '2026-01-15T10:02:00.000Z',
            from: 'TRANSCRIBING',
            to: 'FAILED',
            attempt: 0,
            detail: 'invalid answer',
          },
        ],
      });
    });

    it('has no phone, no recording link and no payload in the answer', async () => {
      const row = await call();
      await event(row.id, '2026-01-15T10:00:00Z', 'PENDING');

      const response = await get(`/api/calls/${row.id}/events`).expect(200);

      const text = JSON.stringify(response.body);
      expect(text).not.toContain(PHONE);
      expect(text).not.toContain(LINK);
      expect(text).not.toContain('rawPayload');
    });
  });

  describe('GET /api/queue', () => {
    it('rejects a request without a key', async () => {
      await request(app.getHttpServer())
        .get('/api/queue')
        .expect(401, { error: 'unauthorized' });
    });

    it('is empty for an empty queue', async () => {
      const response = await get('/api/queue').expect(200);

      expect(response.body).toEqual({
        counts: {
          PENDING: 0,
          TRANSCRIBING: 0,
          TRANSCRIBED: 0,
          SUMMARIZING: 0,
          DONE: 0,
          SKIPPED: 0,
          FAILED: 0,
        },
        waiting: { due: 0, resting: 0, oldestDueAt: null },
        stale: 0,
        failedLast24h: 0,
        attention: [],
      });
    });

    it('counts the calls, the waiting ones, the stale ones and the failed ones', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-01-15T12:00:00Z'));
      await call({ procStatus: 'DONE' });
      await call({ procStatus: 'DONE' });
      const old = await call({
        procStatus: 'PENDING',
        receivedAt: new Date('2026-01-15T09:00:00Z'),
      });
      await call({
        procStatus: 'TRANSCRIBED',
        receivedAt: new Date('2026-01-15T11:00:00Z'),
      });
      // postponed: waits for its time, so it is not "due"
      await call({
        procStatus: 'PENDING',
        nextAttemptAt: new Date('2026-01-15T12:05:00Z'),
        receivedAt: new Date('2026-01-15T08:00:00Z'),
      });
      const hung = await call({
        procStatus: 'SUMMARIZING',
        processingStartedAt: new Date('2026-01-15T11:40:00Z'),
      });
      // started 5 minutes ago: not stale yet
      await call({
        procStatus: 'TRANSCRIBING',
        processingStartedAt: new Date('2026-01-15T11:55:00Z'),
      });
      const failed = await call({
        procStatus: 'FAILED',
        error: 'invalid answer',
      });
      await event(failed.id, '2026-01-15T10:30:00Z', 'FAILED', {
        fromStatus: 'TRANSCRIBING',
        detail: 'invalid answer',
      });
      // failed two days ago: counted in `counts`, not in the last 24 hours
      const longAgo = await call({ procStatus: 'FAILED' });
      await event(longAgo.id, '2026-01-13T10:30:00Z', 'FAILED');

      const response = await get('/api/queue').expect(200);

      expect(response.body.counts).toMatchObject({
        PENDING: 2,
        TRANSCRIBED: 1,
        SUMMARIZING: 1,
        TRANSCRIBING: 1,
        DONE: 2,
        FAILED: 2,
      });
      expect(response.body.waiting).toEqual({
        due: 2,
        resting: 1,
        oldestDueAt: '2026-01-15T09:00:00.000Z',
      });
      expect(response.body.stale).toBe(1);
      expect(response.body.failedLast24h).toBe(1);
      expect(response.body.attention).toEqual([
        {
          id: failed.id,
          status: 'FAILED',
          since: '2026-01-15T10:30:00.000Z',
          detail: 'invalid answer',
        },
        {
          id: hung.id,
          status: 'SUMMARIZING',
          since: '2026-01-15T11:40:00.000Z',
          detail: null,
        },
      ]);
      expect(old.id).toBeGreaterThan(0);
    });

    it('lists at most 20 calls that need attention', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-01-15T12:00:00Z'));
      for (let i = 0; i < 25; i++) {
        const row = await call({ procStatus: 'FAILED' });
        await event(row.id, '2026-01-15T11:00:00Z', 'FAILED');
      }

      const response = await get('/api/queue').expect(200);

      expect(response.body.failedLast24h).toBe(25);
      expect(response.body.attention).toHaveLength(20);
    });

    it('has no phone and no recording link in the answer', async () => {
      const row = await call({ procStatus: 'FAILED', error: 'invalid answer' });
      await event(row.id, new Date().toISOString(), 'FAILED');

      const response = await get('/api/queue').expect(200);

      const text = JSON.stringify(response.body);
      expect(text).not.toContain(PHONE);
      expect(text).not.toContain(LINK);
    });
  });
});
