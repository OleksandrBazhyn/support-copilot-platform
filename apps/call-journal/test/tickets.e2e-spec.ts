import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
import { TicketStatus } from './../src/generated/prisma/client.js';
import { PrismaService } from './../src/prisma/prisma.service.js';
import {
  createTestDatabase,
  type TestDatabase,
} from './support/test-database.js';

const KEY = process.env.N8N_API_KEY as string;
const T0 = new Date('2026-01-15T10:00:00.000Z');
const T1 = new Date('2026-01-15T11:00:00.000Z');
const T2 = new Date('2026-01-15T12:00:00.000Z');

describe('GET /api/tickets (e2e)', () => {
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
    await app.close();
    await db.cleanup();
  });

  const get = (query = '') =>
    request(app.getHttpServer())
      .get(`/api/tickets${query}`)
      .set('X-API-Key', KEY);

  const makeTicket = (
    updatedAt: Date,
    extra: Partial<{
      status: TicketStatus;
      summary: string;
    }> = {},
  ) =>
    db.prisma.ticket.create({
      data: {
        contact: '380000000001',
        summary: extra.summary ?? 'Fixture summary',
        status: extra.status ?? TicketStatus.IN_PROGRESS,
        openedAt: T0,
        lastCallAt: T0,
        isTechnical: true,
        updatedAt,
      },
    });

  describe('key', () => {
    it('rejects a request without a key', async () => {
      await request(app.getHttpServer())
        .get('/api/tickets')
        .expect(401, { error: 'unauthorized' });
    });

    it('rejects a wrong key', async () => {
      await request(app.getHttpServer())
        .get('/api/tickets')
        .set('X-API-Key', `${KEY}x`)
        .expect(401, { error: 'unauthorized' });
    });

    it('accepts the right key', async () => {
      await get().expect(200, []);
    });

    it('leaves /health and the webhook without the key', async () => {
      await request(app.getHttpServer()).get('/health').expect(200);
      await request(app.getHttpServer())
        .post('/webhook/unitalk/invalid-token')
        .send({})
        .expect(404);
    });
  });

  describe('answer', () => {
    it('has exactly the fields of the contract', async () => {
      const product = await db.prisma.product.create({
        data: { name: 'Product A' },
      });
      const type = await db.prisma.requestType.create({
        data: { name: 'Type A' },
      });
      const ticket = await db.prisma.ticket.create({
        data: {
          contact: '380000000001',
          summary: 'Fixture summary',
          status: TicketStatus.DONE,
          openedAt: T0,
          closedAt: T1,
          lastCallAt: T1,
          isTechnical: false,
          updatedAt: T2,
          edrpou: '00000000',
          companyTitle: 'Fixture Co',
          requestTypeId: type.id,
          products: { create: [{ productId: product.id }] },
        },
      });
      // the second call has no known duration: it counts as a call, not as time
      for (const [n, durationSec] of [
        [1, 90],
        [2, null],
        [3, 45],
      ] as const) {
        await db.prisma.call.create({
          data: {
            unitalkCallId: `100000000${n}`,
            rawPayload: {},
            ticketId: ticket.id,
            durationSec,
          },
        });
      }
      // a call of another ticket must not be counted
      const other = await makeTicket(T0);
      await db.prisma.call.create({
        data: {
          unitalkCallId: '1000000099',
          rawPayload: {},
          ticketId: other.id,
          durationSec: 1000,
        },
      });

      const response = await get('?status=DONE').expect(200);

      expect(response.body).toEqual([
        {
          id: ticket.id,
          contact: '380000000001',
          summary: 'Fixture summary',
          status: 'DONE',
          isTechnical: false,
          openedAt: T0.toISOString(),
          closedAt: T1.toISOString(),
          updatedAt: T2.toISOString(),
          lastCallAt: T1.toISOString(),
          callsCount: 3,
          callSeconds: 135,
          products: ['Product A'],
          requestType: 'Type A',
          edrpou: '00000000',
          companyTitle: 'Fixture Co',
        },
      ]);
    });

    it('gives null and empty values for a bare ticket', async () => {
      await makeTicket(T0);

      const response = await get().expect(200);

      expect(response.body).toMatchObject([
        {
          closedAt: null,
          callsCount: 0,
          callSeconds: 0,
          products: [],
          requestType: null,
          edrpou: null,
          companyTitle: null,
        },
      ]);
    });
  });

  describe('filters and order', () => {
    it('filters by status', async () => {
      await makeTicket(T0, { status: TicketStatus.IN_PROGRESS });
      const done = await makeTicket(T1, { status: TicketStatus.DONE });

      const response = await get('?status=DONE').expect(200);

      expect(response.body.map((t: { id: number }) => t.id)).toEqual([done.id]);
    });

    it('takes tickets updated at the given moment or later', async () => {
      await makeTicket(new Date(T1.getTime() - 1));
      const atBorder = await makeTicket(T1);
      const later = await makeTicket(T2);

      const response = await get(
        `?updatedSince=${encodeURIComponent(T1.toISOString())}`,
      ).expect(200);

      expect(response.body.map((t: { id: number }) => t.id)).toEqual([
        atBorder.id,
        later.id,
      ]);
    });

    it('reads an offset in updatedSince', async () => {
      const ticket = await makeTicket(T1);

      // 13:00+02:00 is 11:00Z, the exact moment of the ticket
      const response = await get(
        `?updatedSince=${encodeURIComponent('2026-01-15T13:00:00+02:00')}`,
      ).expect(200);

      expect(response.body.map((t: { id: number }) => t.id)).toEqual([
        ticket.id,
      ]);
    });

    it('combines the filters', async () => {
      await makeTicket(T0, { status: TicketStatus.DONE });
      await makeTicket(T2, { status: TicketStatus.IN_PROGRESS });
      const match = await makeTicket(T2, { status: TicketStatus.DONE });

      const response = await get(
        `?status=DONE&updatedSince=${encodeURIComponent(T1.toISOString())}`,
      ).expect(200);

      expect(response.body.map((t: { id: number }) => t.id)).toEqual([
        match.id,
      ]);
    });

    it('sorts by updatedAt, then by id', async () => {
      const late = await makeTicket(T2);
      const firstOfTwo = await makeTicket(T1);
      const secondOfTwo = await makeTicket(T1);

      const response = await get().expect(200);

      expect(response.body.map((t: { id: number }) => t.id)).toEqual([
        firstOfTwo.id,
        secondOfTwo.id,
        late.id,
      ]);
    });
  });

  describe('invalid query', () => {
    it.each([
      ['an unknown status', 'status=BOGUS'],
      ['a status in the wrong case', 'status=done'],
      ['a date without a time zone', 'updatedSince=2026-01-15T10:00:00'],
      ['a date without a time', 'updatedSince=2026-01-15'],
      ['not a date', 'updatedSince=yesterday'],
      ['an empty updatedSince', 'updatedSince='],
    ])('answers 400 { error } to %s', async (_case, query) => {
      const response = await get(`?${query}`).expect(400);

      expect(Object.keys(response.body)).toEqual(['error']);
      expect(typeof response.body.error).toBe('string');
    });
  });
});
