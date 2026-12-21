import type { ConfigService } from '@nestjs/config';
import { TicketStatus } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { Env } from '../config/env.validation.js';
import {
  createTestDatabase,
  type TestDatabase,
} from '../../test/support/test-database.js';
import { TicketsService } from './tickets.service.js';

const PHONE = '380000000001';
const DAY_MS = 24 * 60 * 60 * 1000;
const CALL_AT = new Date('2026-03-20T10:00:00Z');
const ago = (ms: number) => new Date(CALL_AT.getTime() - ms);

describe('TicketsService.findCandidates (D-20, D-60)', () => {
  let db: TestDatabase;
  let days: number;
  let service: TicketsService;

  beforeEach(async () => {
    db = await createTestDatabase();
    days = 14;
    service = new TicketsService(
      db.prisma as unknown as PrismaService,
      { get: () => days } as unknown as ConfigService<Env, true>,
    );
  });

  afterEach(async () => {
    vi.useRealTimers();
    await db.cleanup();
  });

  const ticket = (
    lastCallAt: Date,
    extra: {
      contact?: string;
      status?: TicketStatus;
      summary?: string;
      requestTypeId?: number;
      productIds?: number[];
    } = {},
  ) =>
    db.prisma.ticket.create({
      data: {
        contact: extra.contact ?? PHONE,
        summary: extra.summary ?? 'Тестове звернення',
        status: extra.status ?? TicketStatus.IN_PROGRESS,
        openedAt: lastCallAt,
        lastCallAt,
        isTechnical: false,
        requestTypeId: extra.requestTypeId,
        products: extra.productIds
          ? { create: extra.productIds.map((productId) => ({ productId })) }
          : undefined,
      },
    });

  const ids = async (at = CALL_AT) =>
    (await service.findCandidates(PHONE, at)).map((c) => c.id);

  it('returns an open ticket within the window', async () => {
    const t = await ticket(ago(DAY_MS));
    expect(await ids()).toEqual([t.id]);
  });

  it('skips a ticket older than the window', async () => {
    await ticket(ago(15 * DAY_MS));
    expect(await ids()).toEqual([]);
  });

  it('includes the boundary of exactly N days and excludes N days + 1 ms', async () => {
    const edge = await ticket(ago(14 * DAY_MS));
    await ticket(ago(14 * DAY_MS + 1));
    expect(await ids()).toEqual([edge.id]);
  });

  it.each([
    TicketStatus.IN_PROGRESS,
    TicketStatus.TASK_ASSIGNED,
    TicketStatus.UNPROCESSED,
    TicketStatus.DONE,
  ])('returns a %s ticket with its status', async (status) => {
    const t = await ticket(ago(DAY_MS), { status });
    expect(await service.findCandidates(PHONE, CALL_AT)).toMatchObject([
      { id: t.id, status },
    ]);
  });

  it('returns a closed ticket within the window and skips a closed one outside it (D-60)', async () => {
    const recent = await ticket(ago(DAY_MS), { status: TicketStatus.DONE });
    await ticket(ago(15 * DAY_MS), { status: TicketStatus.DONE });
    expect(await service.findCandidates(PHONE, CALL_AT)).toMatchObject([
      { id: recent.id, status: TicketStatus.DONE },
    ]);
  });

  it('skips tickets of another phone', async () => {
    await ticket(ago(DAY_MS), { contact: '380000000002' });
    expect(await ids()).toEqual([]);
  });

  it('has no upper bound: a ticket with a later last call is a candidate', async () => {
    const t = await ticket(new Date(CALL_AT.getTime() + DAY_MS));
    expect(await ids()).toEqual([t.id]);
  });

  it('returns the five freshest by last call, newest first', async () => {
    const created = [];
    for (let i = 1; i <= 7; i++) created.push(await ticket(ago(i * DAY_MS)));
    expect(await ids()).toEqual(created.slice(0, 5).map((t) => t.id));
  });

  it('keeps an open ticket among the candidates when five fresher closed ones exist (D-60)', async () => {
    const open = await ticket(ago(10 * DAY_MS));
    const closed = [];
    for (let i = 1; i <= 5; i++) {
      closed.push(await ticket(ago(i * DAY_MS), { status: TicketStatus.DONE }));
    }
    // open first, the rest of the five places go to the freshest closed ones;
    // the result stays ordered by last call, newest first
    expect(await ids()).toEqual([
      ...closed.slice(0, 4).map((t) => t.id),
      open.id,
    ]);
  });

  it('takes at most five candidates in total, open ones first', async () => {
    const open = [];
    for (let i = 6; i <= 8; i++) open.push(await ticket(ago(i * DAY_MS)));
    for (let i = 1; i <= 4; i++) {
      await ticket(ago(i * DAY_MS), { status: TicketStatus.DONE });
    }
    const result = await ids();
    expect(result).toHaveLength(5);
    for (const t of open) expect(result).toContain(t.id);
  });

  it('breaks ties by id descending', async () => {
    const a = await ticket(ago(DAY_MS));
    const b = await ticket(ago(DAY_MS));
    expect(await ids()).toEqual([b.id, a.id]);
  });

  it('does not depend on the current time', async () => {
    const t = await ticket(ago(2 * DAY_MS));
    // only the clock: the database driver must keep its real timers
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(CALL_AT);
    const first = await ids();
    vi.setSystemTime(new Date(CALL_AT.getTime() + 3 * DAY_MS));
    const second = await ids();
    vi.setSystemTime(new Date(CALL_AT.getTime() + 60 * DAY_MS));
    const third = await ids();
    expect(first).toEqual([t.id]);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
  });

  it('returns products and the request type in domain terms', async () => {
    const products = await db.prisma.product.findMany({
      take: 2,
      orderBy: { id: 'asc' },
    });
    const type = await db.prisma.requestType.findFirstOrThrow();
    const full = await ticket(ago(DAY_MS), {
      summary: 'Повне',
      status: TicketStatus.TASK_ASSIGNED,
      requestTypeId: type.id,
      productIds: products.map((p) => p.id),
    });
    const bare = await ticket(ago(2 * DAY_MS), { summary: 'Порожнє' });

    const result = await service.findCandidates(PHONE, CALL_AT);

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      id: full.id,
      summary: 'Повне',
      status: TicketStatus.TASK_ASSIGNED,
      requestType: type.name,
    });
    expect([...result[0].products].sort()).toEqual(
      products.map((p) => p.name).sort(),
    );
    expect(result[1]).toEqual({
      id: bare.id,
      summary: 'Порожнє',
      status: TicketStatus.IN_PROGRESS,
      products: [],
      requestType: null,
      companyTitle: null,
      calls: [],
    });
  });

  const call = (
    ticketId: number,
    startedAt: Date,
    callSummary: string | null,
  ) =>
    db.prisma.call.create({
      data: {
        unitalkCallId: `fixture-${ticketId}-${startedAt.getTime()}-${Math.random()}`,
        rawPayload: {},
        phone: PHONE,
        startedAt,
        callSummary,
        ticketId,
      },
    });

  it('gives the summaries of the calls of the ticket, oldest first (D-63)', async () => {
    const t = await ticket(ago(DAY_MS));
    const second = await call(t.id, ago(2 * DAY_MS), 'Другий');
    const first = await call(t.id, ago(3 * DAY_MS), 'Перший');
    const sameTime = await call(t.id, ago(2 * DAY_MS), 'Третій, той самий час');
    await call(t.id, ago(DAY_MS), 'Останній');

    const [candidate] = await service.findCandidates(PHONE, CALL_AT);

    expect(candidate.calls).toEqual([
      { startedAt: first.startedAt, summary: 'Перший' },
      { startedAt: second.startedAt, summary: 'Другий' },
      { startedAt: sameTime.startedAt, summary: 'Третій, той самий час' },
      { startedAt: ago(DAY_MS), summary: 'Останній' },
    ]);
  });

  it('skips calls without a summary, with an empty one and with a blank one (D-63)', async () => {
    const t = await ticket(ago(DAY_MS));
    await call(t.id, ago(4 * DAY_MS), null);
    await call(t.id, ago(3 * DAY_MS), '');
    await call(t.id, ago(2 * DAY_MS), '   ');
    await call(t.id, ago(DAY_MS), 'Є зміст');

    const [candidate] = await service.findCandidates(PHONE, CALL_AT);

    expect(candidate.calls.map((c) => c.summary)).toEqual(['Є зміст']);
  });

  it('takes the ten latest calls, in chronological order (D-63)', async () => {
    const t = await ticket(ago(DAY_MS));
    for (let i = 1; i <= 12; i++)
      await call(t.id, ago(i * 1000), `Дзвінок ${i}`);

    const [candidate] = await service.findCandidates(PHONE, CALL_AT);

    expect(candidate.calls.map((c) => c.summary)).toEqual(
      [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((i) => `Дзвінок ${i}`),
    );
  });

  it('does not count empty summaries in the limit of ten (D-63)', async () => {
    const t = await ticket(ago(DAY_MS));
    for (let i = 1; i <= 10; i++)
      await call(t.id, ago((i + 5) * 1000), `Дзвінок ${i}`);
    for (let i = 1; i <= 5; i++) await call(t.id, ago(i * 1000), '');

    const [candidate] = await service.findCandidates(PHONE, CALL_AT);

    expect(candidate.calls).toHaveLength(10);
  });

  it('gives the calls of a closed candidate and not the calls of another ticket (D-60, D-63)', async () => {
    const closed = await ticket(ago(DAY_MS), { status: TicketStatus.DONE });
    const other = await ticket(ago(2 * DAY_MS));
    await call(closed.id, ago(DAY_MS), 'Закрите');
    await call(other.id, ago(2 * DAY_MS), 'Інше');

    const result = await service.findCandidates(PHONE, CALL_AT);

    expect(result.find((c) => c.id === closed.id)?.calls).toMatchObject([
      { summary: 'Закрите' },
    ]);
    expect(result.find((c) => c.id === other.id)?.calls).toMatchObject([
      { summary: 'Інше' },
    ]);
  });

  it('shows the company of a candidate (D-62)', async () => {
    const t = await ticket(ago(DAY_MS));
    await db.prisma.ticket.update({
      where: { id: t.id },
      data: { companyTitle: 'Тест ТОВ', edrpou: '12345678' },
    });

    const [candidate] = await service.findCandidates(PHONE, CALL_AT);

    expect(candidate).toMatchObject({ id: t.id, companyTitle: 'Тест ТОВ' });
  });

  it('returns an empty list without candidates', async () => {
    expect(await service.findCandidates(PHONE, CALL_AT)).toEqual([]);
  });

  it('takes the window from TICKET_CANDIDATE_DAYS', async () => {
    days = 3;
    const inside = await ticket(ago(3 * DAY_MS));
    await ticket(ago(4 * DAY_MS));
    expect(await ids()).toEqual([inside.id]);
  });
});

describe('TicketsService.dictionaries (D-27)', () => {
  let db: TestDatabase;

  beforeEach(async () => {
    db = await createTestDatabase();
  });

  afterEach(async () => {
    await db.cleanup();
  });

  it('gives the products with their descriptions and the request types', async () => {
    await db.prisma.product.create({
      data: { name: 'Продукт без опису' },
    });
    const service = new TicketsService(
      db.prisma as unknown as PrismaService,
      { get: () => 14 } as unknown as ConfigService<Env, true>,
    );

    const { products, requestTypes } = await service.dictionaries();

    expect(products).toContainEqual({
      name: 'Продукт без опису',
      description: null,
    });
    expect(products.length).toBeGreaterThan(1);
    expect(products.every((product) => product.name !== '')).toBe(true);
    expect(requestTypes).toEqual(
      (await db.prisma.requestType.findMany({ orderBy: { id: 'asc' } })).map(
        (type) => type.name,
      ),
    );
    expect(requestTypes.length).toBeGreaterThan(0);
  });
});
