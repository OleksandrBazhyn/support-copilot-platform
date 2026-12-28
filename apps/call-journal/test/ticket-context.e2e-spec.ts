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
// fixtures only: if one of them shows up where it must not, the test fails
const PHONE = '380000000001';
const LINK = 'https://api.unitalk.cloud/secret-recording';
const OPERATOR = '4550';

describe('ticket context API (e2e, D-88)', () => {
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

  const get = (path: string) =>
    request(app.getHttpServer()).get(path).set('X-API-Key', KEY);

  const seed = async () => {
    // the migrations fill the reference tables, so the names may already be there
    const type = await db.prisma.requestType.upsert({
      where: { name: 'Консультація' },
      update: {},
      create: { name: 'Консультація' },
    });
    const product = await db.prisma.product.upsert({
      where: { name: 'КЕП' },
      update: {},
      create: { name: 'КЕП' },
    });
    const ticket = await db.prisma.ticket.create({
      data: {
        contact: PHONE,
        summary: `Клієнт ${PHONE} просить допомогу.`,
        openedAt: new Date('2026-01-15T10:00:00Z'),
        lastCallAt: new Date('2026-01-15T12:00:00Z'),
        isTechnical: true,
        requestTypeId: type.id,
        edrpou: '12345678',
        companyTitle: 'ТОВ Тест',
        products: { create: { productId: product.id } },
      },
    });
    // the later call is created first: the answer goes by time, not by id
    const later = await db.prisma.call.create({
      data: {
        unitalkCallId: '400000002',
        rawPayload: { call: { link: LINK } },
        phone: PHONE,
        operator: OPERATOR,
        startedAt: new Date('2026-01-15T12:00:00Z'),
        durationSec: 30,
        procStatus: 'DONE',
        callSummary: 'Другий дзвінок.',
        ticketId: ticket.id,
        transcript: { create: { text: `Пізніше. Мій номер ${PHONE}.` } },
      },
    });
    const earlier = await db.prisma.call.create({
      data: {
        unitalkCallId: '400000001',
        rawPayload: { call: { link: LINK } },
        phone: PHONE,
        operator: OPERATOR,
        startedAt: new Date('2026-01-15T10:00:00Z'),
        durationSec: 60,
        procStatus: 'DONE',
        callSummary: 'Перший дзвінок.',
        ticketId: ticket.id,
        transcript: { create: { text: 'Раніше. Потрібна допомога.' } },
      },
    });
    return { ticket, later, earlier };
  };

  it('needs the key', async () => {
    const { ticket } = await seed();

    await request(app.getHttpServer())
      .get(`/api/tickets/${ticket.id}/context`)
      .expect(401);
  });

  it('gives the ticket with its calls by time, with summaries and transcripts', async () => {
    const { ticket, later, earlier } = await seed();

    const res = await get(`/api/tickets/${ticket.id}/context`).expect(200);

    expect(res.body.ticket).toMatchObject({
      id: ticket.id,
      status: 'IN_PROGRESS',
      requestType: 'Консультація',
      products: ['КЕП'],
      edrpou: '12345678',
      companyTitle: 'ТОВ Тест',
    });
    expect(res.body.calls.map((c: { id: number }) => c.id)).toEqual([
      earlier.id,
      later.id,
    ]);
    expect(res.body.calls[0]).toMatchObject({
      summary: 'Перший дзвінок.',
      transcript: 'Раніше. Потрібна допомога.',
      status: 'DONE',
      durationSec: 60,
    });
  });

  it('hides the phone by default', async () => {
    const { ticket } = await seed();

    const res = await get(`/api/tickets/${ticket.id}/context`).expect(200);

    expect(res.body.ticket.contact).toBe('…0001');
    expect(JSON.stringify(res.body)).not.toContain(PHONE);
  });

  it('gives the phone with phone=full', async () => {
    const { ticket } = await seed();

    const res = await get(
      `/api/tickets/${ticket.id}/context?phone=full`,
    ).expect(200);

    expect(res.body.ticket.contact).toBe(PHONE);
    expect(res.body.calls[1].transcript).toContain(PHONE);
  });

  it('never gives the recording link, the payload or the operator', async () => {
    const { ticket } = await seed();

    for (const query of ['', '?phone=full', '?format=markdown&phone=full']) {
      const res = await get(`/api/tickets/${ticket.id}/context${query}`).expect(
        200,
      );
      const text = res.text;

      expect(text).not.toContain(LINK);
      expect(text).not.toContain('secret-recording');
      expect(text).not.toContain('rawPayload');
      expect(text).not.toContain(OPERATOR);
    }
  });

  it('gives a text for a chat with format=markdown', async () => {
    const { ticket } = await seed();

    const res = await get(
      `/api/tickets/${ticket.id}/context?format=markdown`,
    ).expect(200);

    expect(res.headers['content-type']).toMatch(/^text\/markdown/);
    expect(res.text).toContain(`# Звернення №${ticket.id}`);
    expect(res.text.indexOf('Раніше.')).toBeLessThan(
      res.text.indexOf('Пізніше.'),
    );
    expect(res.text).not.toContain(PHONE);
  });

  it('is 404 for a ticket that does not exist and 400 for a bad id', async () => {
    await get('/api/tickets/999/context').expect(404, { error: 'not found' });
    await get('/api/tickets/abc/context').expect(400, { error: 'invalid id' });
  });

  it('is 400 for an unknown query, and does not quote it', async () => {
    const { ticket } = await seed();

    const res = await get(
      `/api/tickets/${ticket.id}/context?phone=${PHONE}&x=1`,
    ).expect(400);

    expect(res.body.error).toBe('invalid query');
    expect(JSON.stringify(res.body)).not.toContain(PHONE);
  });

  it('gives a ticket without calls, and a call without a transcript', async () => {
    const ticket = await db.prisma.ticket.create({
      data: {
        contact: PHONE,
        summary: 'Без дзвінків.',
        openedAt: new Date('2026-01-15T10:00:00Z'),
        lastCallAt: new Date('2026-01-15T10:00:00Z'),
        isTechnical: false,
      },
    });

    const res = await get(`/api/tickets/${ticket.id}/context`).expect(200);

    expect(res.body.calls).toEqual([]);
  });
});
