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

describe('/api/tickets (e2e)', () => {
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

  const patch = (id: number | string, body: unknown, key: string = KEY) =>
    request(app.getHttpServer())
      .patch(`/api/tickets/${id}`)
      .set('X-API-Key', key)
      .send(body as object);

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
          crmNotes: [],
          crmSyncedAt: null,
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

  describe('PATCH /api/tickets/:id', () => {
    it('rejects a request without a key and a wrong key', async () => {
      const ticket = await makeTicket(T0);
      await request(app.getHttpServer())
        .patch(`/api/tickets/${ticket.id}`)
        .send({ edrpou: '12345678' })
        .expect(401, { error: 'unauthorized' });
      await patch(ticket.id, { edrpou: '12345678' }, `${KEY}x`).expect(401, {
        error: 'unauthorized',
      });
      const row = await db.prisma.ticket.findUnique({
        where: { id: ticket.id },
      });
      expect(row?.edrpou).toBeNull();
    });

    describe('ifNoEdrpou', () => {
      const patchIf = (id: number, body: unknown, query = '?ifNoEdrpou=true') =>
        request(app.getHttpServer())
          .patch(`/api/tickets/${id}${query}`)
          .set('X-API-Key', KEY)
          .send(body as object);

      it('writes the code of a ticket that has none', async () => {
        const ticket = await makeTicket(T0);

        const response = await patchIf(ticket.id, {
          edrpou: '12345678',
        }).expect(200);

        expect(response.body).toMatchObject({ edrpou: '12345678' });
      });

      it('answers 409 and changes nothing when the ticket already has a code', async () => {
        const ticket = await makeTicket(T0);
        await patch(ticket.id, { edrpou: '11111111' }).expect(200);

        await patchIf(ticket.id, { edrpou: '22222222' }).expect(409, {
          error: 'edrpou already set',
        });

        const row = await db.prisma.ticket.findUnique({
          where: { id: ticket.id },
        });
        expect(row?.edrpou).toBe('11111111');
      });

      it('lets a plain patch replace the code, as before', async () => {
        const ticket = await makeTicket(T0);
        await patch(ticket.id, { edrpou: '11111111' }).expect(200);

        await patch(ticket.id, { edrpou: '22222222' }).expect(200);
      });

      it('rejects a value other than true', async () => {
        const ticket = await makeTicket(T0);

        await patchIf(
          ticket.id,
          { edrpou: '12345678' },
          '?ifNoEdrpou=1',
        ).expect(400);
      });
    });

    it('changes the given fields, answers like the list and moves updatedAt', async () => {
      const ticket = await makeTicket(T0);

      const response = await patch(ticket.id, {
        edrpou: ' 12345678 ',
        companyTitle: 'Fixture Co',
        summary: 'New fixture summary',
        isTechnical: false,
      }).expect(200);

      expect(response.body).toMatchObject({
        id: ticket.id,
        edrpou: '12345678',
        companyTitle: 'Fixture Co',
        summary: 'New fixture summary',
        isTechnical: false,
        status: 'IN_PROGRESS',
        contact: '380000000001',
      });
      expect(Object.keys(response.body).sort()).toEqual(
        Object.keys((await get().expect(200)).body[0]).sort(),
      );
      expect(new Date(response.body.updatedAt).getTime()).toBeGreaterThan(
        T0.getTime(),
      );
    });

    it('leaves the fields that were not given', async () => {
      const ticket = await makeTicket(T0, { summary: 'Keep me' });

      await patch(ticket.id, { edrpou: '1234567890' }).expect(200);

      const row = await db.prisma.ticket.findUnique({
        where: { id: ticket.id },
      });
      expect(row).toMatchObject({
        summary: 'Keep me',
        status: TicketStatus.IN_PROGRESS,
        isTechnical: true,
        edrpou: '1234567890',
      });
    });

    it('clears the code and the company with null', async () => {
      const ticket = await db.prisma.ticket.create({
        data: {
          contact: '380000000001',
          summary: 'Fixture summary',
          openedAt: T0,
          lastCallAt: T0,
          isTechnical: true,
          edrpou: '12345678',
          companyTitle: 'Fixture Co',
        },
      });

      const response = await patch(ticket.id, {
        edrpou: null,
        companyTitle: null,
      }).expect(200);

      expect(response.body).toMatchObject({
        edrpou: null,
        companyTitle: null,
      });
    });

    it('closes a ticket on the date of its last call and reopens it', async () => {
      const ticket = await makeTicket(T0);

      const closed = await patch(ticket.id, { status: 'DONE' }).expect(200);
      expect(closed.body).toMatchObject({
        status: 'DONE',
        closedAt: T0.toISOString(),
      });

      const reopened = await patch(ticket.id, {
        status: 'IN_PROGRESS',
      }).expect(200);
      expect(reopened.body).toMatchObject({
        status: 'IN_PROGRESS',
        closedAt: null,
      });
    });

    it('answers 404 { error } for a ticket that is not there', async () => {
      await patch(999999, { edrpou: '12345678' }).expect(404, {
        error: 'ticket not found',
      });
    });

    it.each([
      ['a code of 9 digits', { edrpou: '123456789' }, 'edrpou'],
      ['text in the code', { edrpou: 'abc12345678' }, 'edrpou'],
      ['an empty summary', { summary: '  ' }, 'summary'],
      ['an unknown status', { status: 'BOGUS' }, 'status'],
      ['a non-boolean isTechnical', { isTechnical: 'yes' }, 'isTechnical'],
      ['an unknown field', { contact: '380000000002' }, 'contact'],
      ['an empty body', {}, 'body'],
    ])('answers 400 { error } to %s', async (_case, body, field) => {
      const ticket = await makeTicket(T0);

      const response = await patch(ticket.id, body).expect(400);

      expect(response.body).toEqual({ error: `invalid body: ${field}` });
      const row = await db.prisma.ticket.findUnique({
        where: { id: ticket.id },
      });
      expect(row?.updatedAt).toEqual(T0);
    });

    it.each(['abc', '0', '-1', '1.5'])(
      'answers 400 to the id %s',
      async (id) => {
        await patch(id, { edrpou: '12345678' }).expect(400, {
          error: 'invalid id',
        });
      },
    );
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

  // CRM-2, D-60, D-77: the notes of a closed ticket go to the CRM and are
  // edited when the ticket changes after that
  describe('crmPending', () => {
    const makeDone = (updatedAt: Date, crmSyncedAt?: Date) =>
      db.prisma.ticket.create({
        data: {
          contact: '380000000001',
          summary: 'Fixture summary',
          status: TicketStatus.DONE,
          openedAt: T0,
          closedAt: T0,
          lastCallAt: T0,
          isTechnical: true,
          updatedAt,
          ...(crmSyncedAt && { crmSyncedAt }),
        },
      });
    const ids = (body: { id: number }[]) => body.map((t) => t.id);

    it('gives closed tickets never written and those changed after the last write', async () => {
      const fresh = await makeDone(T1);
      const changed = await makeDone(T2, T1);
      await makeDone(T1, T1);
      await makeDone(T1, T2);
      await makeTicket(T2);

      const response = await get('?crmPending=true').expect(200);

      expect(ids(response.body)).toEqual([fresh.id, changed.id]);
    });

    it('does not combine with updatedSince: a cursor would hide a ticket that failed once', async () => {
      await get(`?crmPending=true&updatedSince=${T1.toISOString()}`).expect(
        400,
      );
    });

    it('combines with status', async () => {
      await makeDone(T1);

      await get('?crmPending=true&status=IN_PROGRESS').expect(200, []);
    });

    it('does not return a ticket that is not closed', async () => {
      await makeTicket(T1);

      await get('?crmPending=true').expect(200, []);
    });

    it('rejects a value other than true', async () => {
      await get('?crmPending=false').expect(400);
      await get('?crmPending=').expect(400);
    });
  });

  describe('withoutEdrpou', () => {
    it('gives only tickets without a code, with any status', async () => {
      const open = await makeTicket(T1);
      await db.prisma.ticket.create({
        data: {
          contact: '380000000001',
          summary: 'Fixture summary',
          openedAt: T0,
          lastCallAt: T0,
          isTechnical: true,
          updatedAt: T2,
          edrpou: '12345678',
        },
      });

      const response = await get('?withoutEdrpou=true').expect(200);

      expect(response.body.map((t: { id: number }) => t.id)).toEqual([open.id]);
    });

    it('combines with status and rejects a value other than true', async () => {
      await makeTicket(T1);

      await get('?withoutEdrpou=true&status=DONE').expect(200, []);
      await get('?withoutEdrpou=false').expect(400);
    });
  });

  describe('PUT /api/tickets/:id/crm-notes', () => {
    const put = (id: number | string, body: unknown, key: string = KEY) =>
      request(app.getHttpServer())
        .put(`/api/tickets/${id}/crm-notes`)
        .set('X-API-Key', key)
        .send(body as object);
    const contactNote = { entity: 'contacts', entityId: 5, noteId: 90 };
    const companyNote = { entity: 'companies', entityId: 41, noteId: 91 };

    it('rejects a request without a key and a wrong key', async () => {
      const ticket = await makeTicket(T0);
      await request(app.getHttpServer())
        .put(`/api/tickets/${ticket.id}/crm-notes`)
        .send({ notes: [contactNote] })
        .expect(401, { error: 'unauthorized' });
      await put(ticket.id, { notes: [contactNote] }, `${KEY}x`).expect(401, {
        error: 'unauthorized',
      });
      expect(await db.prisma.ticketCrmNote.count()).toBe(0);
    });

    it('stores the notes and the time, keeps updatedAt, so the ticket is not pending again', async () => {
      const ticket = await db.prisma.ticket.create({
        data: {
          contact: '380000000001',
          summary: 'Fixture summary',
          status: TicketStatus.DONE,
          openedAt: T0,
          closedAt: T0,
          lastCallAt: T0,
          isTechnical: true,
          updatedAt: T1,
        },
      });

      const response = await put(ticket.id, {
        notes: [contactNote, companyNote],
        syncedAt: T1.toISOString(),
      }).expect(200);

      expect(response.body).toMatchObject({
        id: ticket.id,
        crmNotes: [contactNote, companyNote],
        crmSyncedAt: T1.toISOString(),
        updatedAt: T1.toISOString(),
      });
      await get('?crmPending=true').expect(200, []);
    });

    it('keeps the ticket pending when only some notes are stored', async () => {
      const ticket = await makeTicket(T1);

      const response = await put(ticket.id, { notes: [contactNote] }).expect(
        200,
      );

      expect(response.body).toMatchObject({
        crmNotes: [contactNote],
        crmSyncedAt: null,
      });
    });

    it('replaces the note id of a card on a rewrite and keeps the other cards', async () => {
      const ticket = await makeTicket(T2);
      await put(ticket.id, {
        notes: [contactNote, companyNote],
        syncedAt: T0.toISOString(),
      }).expect(200);

      const response = await put(ticket.id, {
        notes: [{ ...contactNote, noteId: 95 }],
        syncedAt: T2.toISOString(),
      }).expect(200);

      expect(response.body.crmNotes).toEqual([
        { ...contactNote, noteId: 95 },
        companyNote,
      ]);
      expect(await db.prisma.ticketCrmNote.count()).toBe(2);
    });

    it('does not let an older write replace a newer one, and a repeat is fine', async () => {
      const ticket = await makeTicket(T2);
      await put(ticket.id, {
        notes: [contactNote],
        syncedAt: T2.toISOString(),
      }).expect(200);

      await put(ticket.id, {
        notes: [{ ...contactNote, noteId: 70 }],
        syncedAt: T1.toISOString(),
      }).expect(409, { error: 'stale syncedAt' });
      await put(ticket.id, {
        notes: [contactNote],
        syncedAt: T2.toISOString(),
      }).expect(200);

      const rows = await db.prisma.ticketCrmNote.findMany();
      expect(rows).toMatchObject([{ noteId: 90 }]);
    });

    it('rejects a syncedAt later than updatedAt of the ticket and stores nothing', async () => {
      const ticket = await makeTicket(T1);

      await put(ticket.id, {
        notes: [contactNote],
        syncedAt: T2.toISOString(),
      }).expect(400, { error: 'invalid body: syncedAt' });

      expect(await db.prisma.ticketCrmNote.count()).toBe(0);
    });

    it('answers 404 for a ticket that is not there', async () => {
      await put(999, { notes: [contactNote] }).expect(404, {
        error: 'ticket not found',
      });
    });

    it('removes the notes with the ticket', async () => {
      const ticket = await makeTicket(T1);
      await put(ticket.id, { notes: [contactNote] }).expect(200);

      await db.prisma.ticket.delete({ where: { id: ticket.id } });

      expect(await db.prisma.ticketCrmNote.count()).toBe(0);
    });

    it.each([
      ['an invalid id', 'abc', { notes: [contactNote] }],
      ['an empty body', 1, {}],
      ['no notes', 1, { notes: [] }],
      ['a time without notes', 1, { syncedAt: T1.toISOString() }],
      [
        'an unknown entity',
        1,
        { notes: [{ ...contactNote, entity: 'deals' }] },
      ],
      ['a zero noteId', 1, { notes: [{ ...contactNote, noteId: 0 }] }],
      ['a string noteId', 1, { notes: [{ ...contactNote, noteId: '7' }] }],
      ['a missing entityId', 1, { notes: [{ entity: 'leads', noteId: 7 }] }],
      [
        'the same card twice',
        1,
        { notes: [contactNote, { ...contactNote, noteId: 91 }] },
      ],
      [
        'a time without a zone',
        1,
        { notes: [contactNote], syncedAt: '2026-01-15T10:00' },
      ],
      ['an unknown field', 1, { notes: [contactNote], summary: 'x' }],
    ])('answers 400 { error } to %s', async (_case, id, body) => {
      await makeTicket(T0);

      const response = await put(id, body).expect(400);

      expect(Object.keys(response.body)).toEqual(['error']);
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
