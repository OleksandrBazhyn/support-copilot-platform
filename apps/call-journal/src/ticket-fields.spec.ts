import {
  createTestDatabase,
  type TestDatabase,
} from '../test/support/test-database.js';

describe('ticket categories and candidate fields (D-20, D-21)', () => {
  let db: TestDatabase;

  beforeEach(async () => {
    db = await createTestDatabase();
  });

  afterEach(async () => {
    await db.cleanup();
  });

  // anonymized fixtures only
  const insertTicket = (requestTypeId?: number) =>
    db.prisma.ticket.create({
      data: {
        contact: '380000000001',
        summary: 'Тестове звернення',
        openedAt: new Date('2026-01-15T08:00:00Z'),
        lastCallAt: new Date('2026-01-15T08:00:00Z'),
        isTechnical: true,
        requestTypeId,
      },
    });

  const productId = async (name: string) =>
    (await db.prisma.product.findUniqueOrThrow({ where: { name } })).id;

  const indexColumns = (table: string, index: string) =>
    db.prisma
      .$queryRawUnsafe<{ name: string }[]>(
        `SELECT name FROM pragma_index_info('${index}') ORDER BY seqno`,
      )
      .then((rows) => rows.map((row) => row.name));

  it('stores the last call time and the technical flag', async () => {
    const ticket = await insertTicket();

    expect(ticket).toMatchObject({
      lastCallAt: new Date('2026-01-15T08:00:00Z'),
      isTechnical: true,
      requestTypeId: null,
    });
  });

  it('rejects a ticket without the last call time', async () => {
    await expect(
      db.prisma.$executeRawUnsafe(
        `INSERT INTO tickets (contact, summary, opened_at, is_technical)
         VALUES ('380000000001', 'x', 0, 0)`,
      ),
    ).rejects.toThrow(/NOT NULL/i);
  });

  it('rejects a ticket without the technical flag', async () => {
    await expect(
      db.prisma.$executeRawUnsafe(
        `INSERT INTO tickets (contact, summary, opened_at, last_call_at)
         VALUES ('380000000001', 'x', 0, 0)`,
      ),
    ).rejects.toThrow(/NOT NULL/i);
  });

  it('rejects the same product twice in one ticket', async () => {
    const ticket = await insertTicket();
    const product = await productId('Звітність');
    await db.prisma.ticketProduct.create({
      data: { ticketId: ticket.id, productId: product },
    });

    await expect(
      db.prisma.ticketProduct.create({
        data: { ticketId: ticket.id, productId: product },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('allows one product in different tickets and several in one', async () => {
    const first = await insertTicket();
    const second = await insertTicket();

    await db.prisma.ticketProduct.createMany({
      data: [
        { ticketId: first.id, productId: await productId('КЕП') },
        { ticketId: first.id, productId: await productId('Сота') },
        { ticketId: second.id, productId: await productId('КЕП') },
      ],
    });

    await expect(db.prisma.ticketProduct.count()).resolves.toBe(3);
  });

  it('deletes the ticket products together with their ticket', async () => {
    const ticket = await insertTicket();
    await db.prisma.ticketProduct.create({
      data: { ticketId: ticket.id, productId: await productId('КЕП') },
    });

    await db.prisma.ticket.delete({ where: { id: ticket.id } });

    await expect(db.prisma.ticketProduct.count()).resolves.toBe(0);
    await expect(db.prisma.product.count()).resolves.toBe(11);
  });

  it('does not delete a product that has tickets', async () => {
    const ticket = await insertTicket();
    const product = await productId('КЕП');
    await db.prisma.ticketProduct.create({
      data: { ticketId: ticket.id, productId: product },
    });

    await expect(
      db.prisma.product.delete({ where: { id: product } }),
    ).rejects.toMatchObject({ code: 'P2003' });
    await expect(db.prisma.ticketProduct.count()).resolves.toBe(1);
  });

  it('clears the request type of a ticket when the type is deleted', async () => {
    const type = await db.prisma.requestType.findUniqueOrThrow({
      where: { name: 'Помилка ПЗ' },
    });
    const ticket = await insertTicket(type.id);

    await db.prisma.requestType.delete({ where: { id: type.id } });

    await expect(
      db.prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } }),
    ).resolves.toMatchObject({ requestTypeId: null });
  });

  it('indexes tickets by contact and last call time, not by contact alone', async () => {
    await expect(
      indexColumns('tickets', 'tickets_contact_last_call_at_idx'),
    ).resolves.toEqual(['contact', 'last_call_at']);

    const indexes = await db.prisma.$queryRawUnsafe<{ name: string }[]>(
      `SELECT name FROM pragma_index_list('tickets')`,
    );
    expect(indexes.map((index) => index.name)).not.toContain(
      'tickets_contact_idx',
    );
  });
});
