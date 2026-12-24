import type { ConfigService } from '@nestjs/config';
import {
  createTestDatabase,
  type TestDatabase,
} from '../../test/support/test-database.js';
import { type Prisma, ProcStatus } from '../generated/prisma/client.js';
import type { CallAnalysis } from '../processing/llm.provider.js';
import type { Env } from '../config/env.validation.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { TicketsService } from '../tickets/tickets.service.js';
import { CallsService } from './calls.service.js';

// D-86: every change of a call's state leaves one row in `call_events`,
// written in the same transaction as the change
describe('call events (D-86)', () => {
  let db: TestDatabase;
  let service: CallsService;
  const now = new Date('2026-01-15T10:00:00Z');
  const minutes = (count: number) => new Date(now.getTime() + count * 60_000);

  beforeEach(async () => {
    db = await createTestDatabase();
    const prisma = db.prisma as unknown as PrismaService;
    service = new CallsService(
      prisma,
      new TicketsService(prisma, {
        get: () => 14,
      } as unknown as ConfigService<Env, true>),
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.cleanup();
  });

  // anonymized fixtures only
  const insert = (
    unitalkCallId: string,
    override: Partial<Prisma.CallUncheckedCreateInput> = {},
  ) =>
    db.prisma.call.create({
      data: {
        unitalkCallId,
        receivedAt: minutes(-60),
        startedAt: minutes(-60),
        phone: '380000000001',
        durationSec: 5,
        rawPayload: {},
        operator: '4550',
        ...override,
      },
    });

  const events = async () =>
    (await db.prisma.callEvent.findMany({ orderBy: { id: 'asc' } })).map(
      ({ fromStatus, toStatus, attempt, detail }) => ({
        fromStatus,
        toStatus,
        attempt,
        detail,
      }),
    );

  const note: CallAnalysis = {
    has_content: true,
    call_summary: 'Клієнт питає про ПДВ',
    is_technical: false,
    ticket_id: null,
    ticket_summary: 'Питання про ПДВ',
    ticket_status: 'IN_PROGRESS',
    products: [],
    request_type: null,
    company_index: null,
  };

  const transcribed = async (unitalkCallId: string) => {
    const call = await insert(unitalkCallId, {
      procStatus: ProcStatus.TRANSCRIBED,
    });
    await db.prisma.callTranscript.create({
      data: { callId: call.id, text: 'text' },
    });
    return call;
  };

  it('records the receipt of a call', async () => {
    await service.createIfNew({
      unitalkCallId: '1000000001',
      rawPayload: {},
      phone: '380000000001',
    });

    expect(await events()).toEqual([
      {
        fromStatus: null,
        toStatus: ProcStatus.PENDING,
        attempt: 0,
        detail: null,
      },
    ]);
  });

  it('records why a call was never queued', async () => {
    await service.createIfNew({
      unitalkCallId: '1000000001',
      rawPayload: {},
      procStatus: ProcStatus.FAILED,
      error: 'operator not recognized',
    });

    expect(await events()).toEqual([
      {
        fromStatus: null,
        toStatus: ProcStatus.FAILED,
        attempt: 0,
        detail: 'operator not recognized',
      },
    ]);
  });

  it('records nothing for a repeated webhook', async () => {
    const call = { unitalkCallId: '1000000001', rawPayload: {} };
    await service.createIfNew(call);
    await service.createIfNew(call);

    expect(await db.prisma.callEvent.count()).toBe(1);
  });

  it('follows a call from the queue to done', async () => {
    await insert('one');

    const call = await service.claimNext(['4550'], now);
    await service.complete(call!, 'text');
    const claimed = await service.claimTranscribed(['4550'], now);
    await service.finish(claimed!.call, note, now);

    expect(await events()).toEqual([
      {
        fromStatus: ProcStatus.PENDING,
        toStatus: ProcStatus.TRANSCRIBING,
        attempt: 0,
        detail: null,
      },
      {
        fromStatus: ProcStatus.TRANSCRIBING,
        toStatus: ProcStatus.TRANSCRIBED,
        attempt: 0,
        detail: null,
      },
      {
        fromStatus: ProcStatus.TRANSCRIBED,
        toStatus: ProcStatus.SUMMARIZING,
        attempt: 0,
        detail: null,
      },
      {
        fromStatus: ProcStatus.SUMMARIZING,
        toStatus: ProcStatus.DONE,
        attempt: 0,
        detail: null,
      },
    ]);
  });

  it('says that a call had no content', async () => {
    await transcribed('one');
    const claimed = await service.claimTranscribed(['4550'], now);

    await service.finish(
      claimed!.call,
      { ...note, has_content: false, ticket_summary: '', call_summary: '' },
      now,
    );

    expect((await events()).at(-1)).toMatchObject({
      toStatus: ProcStatus.DONE,
      detail: 'no content',
    });
  });

  it('records a failed attempt with its reason, then the third one as failed', async () => {
    await insert('one', {
      attempts: 1,
      procStatus: ProcStatus.TRANSCRIBING,
      processingStartedAt: now,
    });
    const first = await db.prisma.call.findUniqueOrThrow({
      where: { unitalkCallId: 'one' },
    });

    await service.retryLater(first, 'invalid answer', now);
    const again = await db.prisma.call.findUniqueOrThrow({
      where: { unitalkCallId: 'one' },
    });
    await db.prisma.call.update({
      where: { id: again.id },
      data: {
        procStatus: ProcStatus.TRANSCRIBING,
        processingStartedAt: now,
      },
    });
    const third = await db.prisma.call.findUniqueOrThrow({
      where: { unitalkCallId: 'one' },
    });
    await service.retryLater(third, 'invalid answer', now);

    expect(await events()).toEqual([
      {
        fromStatus: ProcStatus.TRANSCRIBING,
        toStatus: ProcStatus.PENDING,
        attempt: 2,
        detail: 'invalid answer',
      },
      {
        fromStatus: ProcStatus.TRANSCRIBING,
        toStatus: ProcStatus.FAILED,
        attempt: 3,
        detail: 'invalid answer',
      },
    ]);
  });

  it('records a postponed call without an attempt', async () => {
    await transcribed('one');
    const claimed = await service.claimTranscribed(['4550'], now);

    await service.postpone(claimed!.call, 'llm unavailable', now);

    expect((await events()).at(-1)).toEqual({
      fromStatus: ProcStatus.SUMMARIZING,
      toStatus: ProcStatus.TRANSCRIBED,
      attempt: 0,
      detail: 'llm unavailable',
    });
  });

  it('records a skipped call with the reason', async () => {
    const call = await insert('one', {
      procStatus: ProcStatus.TRANSCRIBING,
      processingStartedAt: now,
    });

    await service.skip(call, 'no conversation', now);

    expect(await events()).toEqual([
      {
        fromStatus: ProcStatus.TRANSCRIBING,
        toStatus: ProcStatus.SKIPPED,
        attempt: 0,
        detail: 'no conversation',
      },
    ]);
  });

  it('records a call released after it hung', async () => {
    await insert('one', {
      procStatus: ProcStatus.SUMMARIZING,
      processingStartedAt: minutes(-11),
    });

    await service.releaseStale(now);

    expect(await events()).toEqual([
      {
        fromStatus: ProcStatus.SUMMARIZING,
        toStatus: ProcStatus.TRANSCRIBED,
        attempt: 1,
        detail: 'interrupted',
      },
    ]);
  });

  it('records nothing for a late result of a released attempt', async () => {
    const call = await insert('late', {
      procStatus: ProcStatus.TRANSCRIBING,
      processingStartedAt: minutes(-11),
    });
    await service.releaseStale(now);
    const before = await db.prisma.callEvent.count();

    await service.complete(call, 'late text');
    await service.skip(call, 'late skip', now);

    expect(await db.prisma.callEvent.count()).toBe(before);
  });

  it('writes no event when the change itself is rolled back (invariant 6)', async () => {
    await insert('one');
    const call = await service.claimNext(['4550'], now);
    const before = await db.prisma.callEvent.count();

    // a transcript that cannot be saved: the whole transaction is undone
    await expect(service.complete(call!, undefined as never)).rejects.toThrow();

    expect(await db.prisma.callEvent.count()).toBe(before);
    await expect(
      db.prisma.call.findUniqueOrThrow({ where: { unitalkCallId: 'one' } }),
    ).resolves.toMatchObject({ procStatus: ProcStatus.TRANSCRIBING });
  });

  it('removes the events together with the call', async () => {
    const call = await insert('one');
    await service.claimNext(['4550'], now);

    await db.prisma.call.delete({ where: { id: call.id } });

    expect(await db.prisma.callEvent.count()).toBe(0);
  });

  describe('purgeEvents', () => {
    it('deletes events older than the given number of days and keeps the rest', async () => {
      const call = await insert('one');
      const at = (days: number) => new Date(now.getTime() - days * 86_400_000);
      await db.prisma.callEvent.createMany({
        data: [
          { callId: call.id, at: at(91), toStatus: 'PENDING', attempt: 0 },
          { callId: call.id, at: at(90.5), toStatus: 'DONE', attempt: 0 },
          { callId: call.id, at: at(89), toStatus: 'DONE', attempt: 0 },
        ],
      });

      await expect(service.purgeEvents(90, now)).resolves.toBe(2);

      expect(await db.prisma.callEvent.count()).toBe(1);
    });
  });
});
