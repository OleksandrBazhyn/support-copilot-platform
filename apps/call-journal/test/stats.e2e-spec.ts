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

// Kyiv is UTC+2 in winter: 22:30Z on the 14th is 00:30 on the 15th
const at = (iso: string) => new Date(iso);

describe('GET /api/stats/daily (e2e)', () => {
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

  const get = (query: string) =>
    request(app.getHttpServer())
      .get(`/api/stats/daily${query}`)
      .set('X-API-Key', KEY);

  let n = 0;
  const call = (
    startedAt: Date | null,
    extra: { receivedAt?: Date; direction?: 'IN' | 'OUT' } = {},
  ) =>
    db.prisma.call.create({
      data: {
        unitalkCallId: `20000000${++n}`,
        rawPayload: {},
        startedAt,
        direction: extra.direction ?? 'IN',
        ...(extra.receivedAt && { receivedAt: extra.receivedAt }),
      },
    });

  const ticket = (openedAt: Date, isTechnical: boolean) =>
    db.prisma.ticket.create({
      data: {
        contact: '380000000001',
        summary: 'Fixture summary',
        openedAt,
        lastCallAt: openedAt,
        isTechnical,
      },
    });

  it('rejects a request without a key', async () => {
    await request(app.getHttpServer())
      .get('/api/stats/daily?from=2026-01-15&to=2026-01-15')
      .expect(401, { error: 'unauthorized' });
  });

  it('counts calls of any direction and status by the Kyiv day', async () => {
    await call(at('2026-01-15T08:00:00Z'));
    await call(at('2026-01-15T09:00:00Z'), { direction: 'OUT' });
    // 00:30 on the 16th in Kyiv, 22:30Z on the 15th
    await call(at('2026-01-15T22:30:00Z'));
    // 23:30 on the 14th in Kyiv, 21:30Z
    await call(at('2026-01-14T21:30:00Z'));

    const response = await get('?from=2026-01-14&to=2026-01-16').expect(200);

    expect(response.body).toEqual([
      { date: '2026-01-14', calls: 1, technicalTickets: 0 },
      { date: '2026-01-15', calls: 2, technicalTickets: 0 },
      { date: '2026-01-16', calls: 1, technicalTickets: 0 },
    ]);
  });

  it('takes the time of receiving for a call without a start', async () => {
    await call(null, { receivedAt: at('2026-01-15T10:00:00Z') });

    const response = await get('?from=2026-01-15&to=2026-01-15').expect(200);

    expect(response.body).toEqual([
      { date: '2026-01-15', calls: 1, technicalTickets: 0 },
    ]);
  });

  it('counts the technical tickets opened that day, not the others', async () => {
    await ticket(at('2026-01-15T08:00:00Z'), true);
    await ticket(at('2026-01-15T09:00:00Z'), true);
    await ticket(at('2026-01-15T10:00:00Z'), false);
    // opened on the 16th in Kyiv
    await ticket(at('2026-01-15T22:30:00Z'), true);

    const response = await get('?from=2026-01-15&to=2026-01-16').expect(200);

    expect(response.body).toEqual([
      { date: '2026-01-15', calls: 0, technicalTickets: 2 },
      { date: '2026-01-16', calls: 0, technicalTickets: 1 },
    ]);
  });

  it('gives a zero day for every date of the range', async () => {
    const response = await get('?from=2026-01-15&to=2026-01-17').expect(200);

    expect(response.body).toEqual([
      { date: '2026-01-15', calls: 0, technicalTickets: 0 },
      { date: '2026-01-16', calls: 0, technicalTickets: 0 },
      { date: '2026-01-17', calls: 0, technicalTickets: 0 },
    ]);
  });

  it('answers a single day when from equals to', async () => {
    const response = await get('?from=2026-01-15&to=2026-01-15').expect(200);

    expect(response.body).toHaveLength(1);
  });

  it.each([
    ['no dates', '', 'from, to'],
    ['no to', '?from=2026-01-15', 'to'],
    ['a date with a time', '?from=2026-01-15T10:00:00Z&to=2026-01-16', 'from'],
    ['not a date', '?from=yesterday&to=2026-01-16', 'from'],
    ['a day that does not exist', '?from=2026-02-30&to=2026-03-01', 'from'],
    ['from after to', '?from=2026-01-16&to=2026-01-15', 'to'],
    ['a range over 62 days', '?from=2026-01-01&to=2026-03-10', 'to'],
    ['an unknown parameter', '?from=2026-01-15&to=2026-01-15&x=1', 'x'],
  ])('answers 400 { error } to %s', async (_case, query, fields) => {
    const response = await get(query).expect(400);

    expect(response.body).toEqual({ error: `invalid query: ${fields}` });
  });
});
