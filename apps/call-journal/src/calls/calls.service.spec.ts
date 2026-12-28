import { InternalServerErrorException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import {
  createTestDatabase,
  type TestDatabase,
} from '../../test/support/test-database.js';
import {
  type Prisma,
  ProcStatus,
  TicketStatus,
} from '../generated/prisma/client.js';
import type { CallAnalysis } from '../processing/llm.provider.js';
import type { Env } from '../config/env.validation.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { TicketsService } from '../tickets/tickets.service.js';
import { CallsService } from './calls.service.js';

describe('CallsService queue', () => {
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
    await db.cleanup();
  });

  // anonymized fixtures only; the queue orders by receivedAt, so it is explicit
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

  const find = (unitalkCallId: string) =>
    db.prisma.call.findUniqueOrThrow({ where: { unitalkCallId } });

  describe('createIfNew (TEL-1.5)', () => {
    const data = {
      unitalkCallId: '1000000001',
      rawPayload: {},
      phone: '380000000001',
    };

    it('saves a new call', async () => {
      await expect(service.createIfNew(data)).resolves.toBe(true);

      await expect(find('1000000001')).resolves.toMatchObject({
        procStatus: ProcStatus.PENDING,
        attempts: 0,
      });
    });

    it('reports a repeated UniTalk id without a second row (FR-2)', async () => {
      await service.createIfNew(data);

      await expect(service.createIfNew(data)).resolves.toBe(false);
      await expect(db.prisma.call.count()).resolves.toBe(1);
    });

    it('hides the cause of an unexpected error', async () => {
      const broken = { ...data, procStatus: 'BOGUS' as never };

      await expect(service.createIfNew(broken)).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
    });
  });

  describe('claimNext (TEL-1.5)', () => {
    it('claims the oldest received call and marks it transcribing', async () => {
      await insert('newer', { receivedAt: minutes(-5) });
      await insert('older', { receivedAt: minutes(-30) });

      await expect(service.claimNext(['4550'], now)).resolves.toMatchObject({
        unitalkCallId: 'older',
      });
      await expect(find('older')).resolves.toMatchObject({
        procStatus: ProcStatus.TRANSCRIBING,
        processingStartedAt: now,
      });
    });

    it('never gives the same call twice', async () => {
      await insert('one');

      const claimed = await Promise.all([
        service.claimNext(['4550'], now),
        service.claimNext(['4550'], now),
      ]);

      expect(claimed.filter(Boolean)).toHaveLength(1);
    });

    // the test above does not prove the condition of the update: SQLite runs the
    // two claims one after another, so the second finds no pending call at all.
    // Here both read the call before either writes: only `updateMany` decides.
    it('gives the call to one of two claims that both read it as pending', async () => {
      const row = await insert('one');
      vi.spyOn(db.prisma.call, 'findFirst').mockResolvedValue(row);

      const claimed = await Promise.all([
        service.claimNext(['4550'], now),
        service.claimNext(['4550'], now),
      ]);

      expect(claimed.filter(Boolean)).toHaveLength(1);
      await expect(find('one')).resolves.toMatchObject({
        procStatus: ProcStatus.TRANSCRIBING,
      });
    });

    it('waits for next_attempt_at (FR-8)', async () => {
      await insert('retry', { nextAttemptAt: minutes(1) });

      await expect(service.claimNext(['4550'], now)).resolves.toBeNull();
      await expect(
        service.claimNext(['4550'], minutes(1)),
      ).resolves.toMatchObject({ unitalkCallId: 'retry' });
    });

    it('ignores calls that are not pending', async () => {
      await insert('transcribing', { procStatus: ProcStatus.TRANSCRIBING });
      await insert('done', { procStatus: ProcStatus.DONE });
      await insert('failed', { procStatus: ProcStatus.FAILED });

      await expect(service.claimNext(['4550'], now)).resolves.toBeNull();
    });

    it("never claims another operator's call", async () => {
      await insert('foreign', { operator: '1205' });
      await insert('unknown', { operator: null });

      await expect(service.claimNext(['4550'], now)).resolves.toBeNull();
    });
  });

  describe('transitions', () => {
    it('releases only calls transcribing for over 10 minutes (FR-9)', async () => {
      const transcribing = ProcStatus.TRANSCRIBING;
      await insert('stale', {
        procStatus: transcribing,
        processingStartedAt: minutes(-11),
      });
      await insert('fresh', {
        procStatus: transcribing,
        processingStartedAt: minutes(-9),
      });

      await expect(service.releaseStale(now)).resolves.toBe(1);
      await expect(find('stale')).resolves.toMatchObject({
        procStatus: ProcStatus.PENDING,
        processingStartedAt: null,
        attempts: 1,
        nextAttemptAt: minutes(5),
      });
      await expect(find('fresh')).resolves.toMatchObject({
        procStatus: transcribing,
      });
    });

    it('gives up after the third attempt (FR-8)', async () => {
      const call = await insert('broken', {
        attempts: 2,
        procStatus: ProcStatus.TRANSCRIBING,
        processingStartedAt: minutes(-1),
      });

      await service.retryLater(call, 'boom', now);

      await expect(find('broken')).resolves.toMatchObject({
        procStatus: ProcStatus.FAILED,
        attempts: 3,
        error: 'boom',
        nextAttemptAt: null,
      });
    });

    it('stores the transcript and marks the call transcribed', async () => {
      const call = await insert('one', {
        error: 'old',
        attempts: 2,
        procStatus: ProcStatus.TRANSCRIBING,
        processingStartedAt: minutes(-1),
      });

      await service.complete(call, 'first');

      await expect(find('one')).resolves.toMatchObject({
        procStatus: ProcStatus.TRANSCRIBED,
        attempts: 0,
        error: null,
        processingStartedAt: null,
      });
      await expect(db.prisma.callTranscript.findMany()).resolves.toMatchObject([
        { callId: call.id, text: 'first' },
      ]);
    });

    it('ignores a repeated complete of the same attempt', async () => {
      const call = await insert('one', {
        procStatus: ProcStatus.TRANSCRIBING,
        processingStartedAt: minutes(-1),
      });

      await service.complete(call, 'first');
      await service.complete(call, 'second');

      await expect(db.prisma.callTranscript.findMany()).resolves.toMatchObject([
        { callId: call.id, text: 'first' },
      ]);
    });

    it('replaces an existing transcript on a new attempt', async () => {
      const call = await insert('one', {
        procStatus: ProcStatus.TRANSCRIBING,
        processingStartedAt: minutes(-1),
      });
      await db.prisma.callTranscript.create({
        data: { callId: call.id, text: 'old' },
      });

      await service.complete(call, 'new');

      await expect(db.prisma.callTranscript.findMany()).resolves.toMatchObject([
        { callId: call.id, text: 'new' },
      ]);
    });

    it('postpones without using up an attempt', async () => {
      const call = await insert('one', {
        procStatus: ProcStatus.TRANSCRIBING,
        processingStartedAt: minutes(-1),
      });

      await service.postpone(call, 'whisper unavailable', now);

      await expect(find('one')).resolves.toMatchObject({
        procStatus: ProcStatus.PENDING,
        attempts: 0,
        nextAttemptAt: minutes(1),
      });
    });

    it('goes back to transcribed when the summary step fails', async () => {
      const call = await insert('summary', {
        procStatus: ProcStatus.SUMMARIZING,
        processingStartedAt: minutes(-1),
      });

      await service.retryLater(call, 'boom', now);

      await expect(find('summary')).resolves.toMatchObject({
        procStatus: ProcStatus.TRANSCRIBED,
        attempts: 1,
        nextAttemptAt: minutes(5),
      });
    });

    it('writes nothing when saving the transcript fails', async () => {
      const call = await insert('one', {
        procStatus: ProcStatus.TRANSCRIBING,
        processingStartedAt: minutes(-1),
      });

      await expect(
        service.complete(call, undefined as never),
      ).rejects.toThrow();

      await expect(find('one')).resolves.toMatchObject({
        procStatus: ProcStatus.TRANSCRIBING,
      });
      await expect(db.prisma.callTranscript.count()).resolves.toBe(0);
    });

    it('ignores a late result of an attempt that was released', async () => {
      const call = await insert('late', {
        procStatus: ProcStatus.TRANSCRIBING,
        processingStartedAt: minutes(-11),
      });
      await service.releaseStale(now);

      await service.complete(call, 'late text');
      await service.skip(call, 'late skip', now);

      await expect(find('late')).resolves.toMatchObject({
        procStatus: ProcStatus.PENDING,
        error: 'interrupted',
      });
      await expect(db.prisma.callTranscript.count()).resolves.toBe(0);
    });

    it('ignores a late result after the call was claimed again', async () => {
      const call = await insert('again', {
        procStatus: ProcStatus.TRANSCRIBING,
        processingStartedAt: minutes(-11),
      });
      await service.releaseStale(now);
      await service.claimNext(['4550'], minutes(6));

      // same status as the first attempt, but not the same claim
      await service.complete(call, 'late text');
      await service.skip(call, 'late skip', minutes(7));

      await expect(find('again')).resolves.toMatchObject({
        procStatus: ProcStatus.TRANSCRIBING,
        processingStartedAt: minutes(6),
        error: 'interrupted',
      });
      await expect(db.prisma.callTranscript.count()).resolves.toBe(0);
    });

    it('skips a call that is being processed', async () => {
      const call = await insert('quiet', {
        procStatus: ProcStatus.TRANSCRIBING,
        processingStartedAt: minutes(-1),
      });

      await service.skip(call, 'no conversation', now);

      await expect(find('quiet')).resolves.toMatchObject({
        procStatus: ProcStatus.SKIPPED,
        error: 'no conversation',
        processedAt: now,
        processingStartedAt: null,
      });
    });
  });

  describe('summarizing (TEL-4.2)', () => {
    const note: CallAnalysis = {
      has_content: true,
      call_summary: 'Клієнт питає про ПДВ',
      is_technical: true,
      ticket_id: null,
      ticket_summary: 'Питання про ПДВ',
      ticket_status: 'IN_PROGRESS',
      products: [],
      request_type: null,
      company_index: null,
    };
    const noContent: CallAnalysis = {
      has_content: false,
      call_summary: '',
      is_technical: false,
      ticket_id: null,
      ticket_summary: '',
      ticket_status: 'IN_PROGRESS',
      products: [],
      request_type: null,
      company_index: null,
    };

    const transcribed = async (
      unitalkCallId: string,
      override: Partial<Prisma.CallUncheckedCreateInput> = {},
    ) => {
      const call = await insert(unitalkCallId, {
        procStatus: ProcStatus.TRANSCRIBED,
        ...override,
      });
      await db.prisma.callTranscript.create({
        data: { callId: call.id, text: `text of ${unitalkCallId}` },
      });
      return call;
    };

    describe('claimTranscribed', () => {
      it('claims the oldest received call with its transcript', async () => {
        // other phones: calls of one phone go in the order of started_at (D-22)
        await transcribed('newer', {
          receivedAt: minutes(-5),
          phone: '380000000002',
        });
        await transcribed('older', { receivedAt: minutes(-10) });

        const claimed = await service.claimTranscribed(['4550'], now);

        expect(claimed).toMatchObject({
          call: {
            unitalkCallId: 'older',
            procStatus: ProcStatus.SUMMARIZING,
            processingStartedAt: now,
          },
          text: 'text of older',
        });
        await expect(find('older')).resolves.toMatchObject({
          procStatus: ProcStatus.SUMMARIZING,
          processingStartedAt: now,
        });
        await expect(find('newer')).resolves.toMatchObject({
          procStatus: ProcStatus.TRANSCRIBED,
        });
      });

      it('breaks a tie of receivedAt by id', async () => {
        await transcribed('first');
        await transcribed('second', { phone: '380000000002' });

        await expect(
          service.claimTranscribed(['4550'], now),
        ).resolves.toMatchObject({
          call: { unitalkCallId: 'first' },
        });
      });

      it('takes calls of any operator', async () => {
        await transcribed('other', { operator: '1205' });

        await expect(
          service.claimTranscribed(['4550'], now),
        ).resolves.not.toBeNull();
      });

      it('waits for next_attempt_at', async () => {
        await transcribed('retry', { nextAttemptAt: minutes(1) });

        await expect(
          service.claimTranscribed(['4550'], now),
        ).resolves.toBeNull();
        await expect(
          service.claimTranscribed(['4550'], minutes(1)),
        ).resolves.toMatchObject({ call: { unitalkCallId: 'retry' } });
      });

      it('ignores calls that are not transcribed', async () => {
        await insert('pending');
        await insert('done', { procStatus: ProcStatus.DONE });

        await expect(
          service.claimTranscribed(['4550'], now),
        ).resolves.toBeNull();
      });

      describe('order of the calls of one phone (D-22)', () => {
        const blocking = [
          ProcStatus.PENDING,
          ProcStatus.TRANSCRIBING,
          ProcStatus.TRANSCRIBED,
          ProcStatus.SUMMARIZING,
        ];

        // the earlier call rests until next_attempt_at, so it is not taken itself
        const earlier = (override: Partial<Prisma.CallUncheckedCreateInput>) =>
          insert('earlier', {
            startedAt: minutes(-50),
            ...override,
          });

        it.each(blocking)(
          'does not take a later call while the earlier one is %s',
          async (procStatus) => {
            await earlier({ procStatus, nextAttemptAt: minutes(30) });
            await transcribed('later', { startedAt: minutes(-40) });

            await expect(
              service.claimTranscribed(['4550'], now),
            ).resolves.toBeNull();
            await expect(find('later')).resolves.toMatchObject({
              procStatus: ProcStatus.TRANSCRIBED,
            });
          },
        );

        it.each([ProcStatus.DONE, ProcStatus.SKIPPED, ProcStatus.FAILED])(
          'takes a later call when the earlier one is %s',
          async (procStatus) => {
            await earlier({ procStatus });
            await transcribed('later', { startedAt: minutes(-40) });

            await expect(
              service.claimTranscribed(['4550'], now),
            ).resolves.toMatchObject({ call: { unitalkCallId: 'later' } });
          },
        );

        it('takes the earlier call first, and the later one only after it is done', async () => {
          await transcribed('later', { startedAt: minutes(-40) });
          await transcribed('earlier', { startedAt: minutes(-50) });

          const first = await service.claimTranscribed(['4550'], now);
          expect(first?.call.unitalkCallId).toBe('earlier');
          await expect(
            service.claimTranscribed(['4550'], now),
          ).resolves.toBeNull();

          await service.finish(first!.call, noContent, now);
          await expect(
            service.claimTranscribed(['4550'], now),
          ).resolves.toMatchObject({ call: { unitalkCallId: 'later' } });
        });

        it('orders by started_at, not by receivedAt or id', async () => {
          await transcribed('later', {
            startedAt: minutes(-40),
            receivedAt: minutes(-90),
          });
          await transcribed('earlier', {
            startedAt: minutes(-50),
            receivedAt: minutes(-10),
          });

          await expect(
            service.claimTranscribed(['4550'], now),
          ).resolves.toMatchObject({ call: { unitalkCallId: 'earlier' } });
        });

        it('breaks a tie of started_at by id', async () => {
          await earlier({
            startedAt: minutes(-40),
            nextAttemptAt: minutes(30),
          });
          await transcribed('later', { startedAt: minutes(-40) });

          await expect(
            service.claimTranscribed(['4550'], now),
          ).resolves.toBeNull();
        });

        it('waits for an earlier call that rests until its next attempt', async () => {
          await transcribed('earlier', {
            startedAt: minutes(-50),
            nextAttemptAt: minutes(1),
          });
          await transcribed('later', { startedAt: minutes(-40) });

          await expect(
            service.claimTranscribed(['4550'], now),
          ).resolves.toBeNull();
          await expect(
            service.claimTranscribed(['4550'], minutes(1)),
          ).resolves.toMatchObject({ call: { unitalkCallId: 'earlier' } });
        });

        it('takes a call of another phone, although the oldest call is blocked', async () => {
          await earlier({ nextAttemptAt: minutes(30) });
          await transcribed('blocked', { startedAt: minutes(-45) });
          await transcribed('other', {
            phone: '380000000002',
            startedAt: minutes(-40),
            receivedAt: minutes(-5),
          });

          await expect(
            service.claimTranscribed(['4550'], now),
          ).resolves.toMatchObject({ call: { unitalkCallId: 'other' } });
        });

        it.each([
          ['of another operator', { operator: '1205' }],
          ['without an operator', { operator: null }],
        ])('is not held back by an earlier call %s', async (_c, override) => {
          await earlier({ procStatus: ProcStatus.PENDING, ...override });
          await transcribed('later', { startedAt: minutes(-40) });

          await expect(
            service.claimTranscribed(['4550'], now),
          ).resolves.toMatchObject({ call: { unitalkCallId: 'later' } });
        });

        it('is held back by an earlier call only of the operators it is given', async () => {
          await earlier({
            procStatus: ProcStatus.PENDING,
            operator: '1205',
          });
          await transcribed('later', { startedAt: minutes(-40) });

          await expect(
            service.claimTranscribed(['4550', '1205'], now),
          ).resolves.toBeNull();
        });

        it('does not hold back calls without a phone', async () => {
          await earlier({ procStatus: ProcStatus.PENDING, phone: null });
          await transcribed('later', { startedAt: minutes(-40), phone: null });

          await expect(
            service.claimTranscribed(['4550'], now),
          ).resolves.toMatchObject({ call: { unitalkCallId: 'later' } });
        });

        it('does not hold back a call without a start time, and is not held back by one', async () => {
          await earlier({ procStatus: ProcStatus.PENDING, startedAt: null });
          await transcribed('later', { startedAt: minutes(-40) });
          await transcribed('unknown', { startedAt: null });

          const taken = await service.claimTranscribed(['4550'], now);

          expect(taken?.call.unitalkCallId).toBe('later');
          await expect(
            service.claimTranscribed(['4550'], now),
          ).resolves.toMatchObject({ call: { unitalkCallId: 'unknown' } });
        });

        it('works without operators: nothing blocks', async () => {
          await earlier({ procStatus: ProcStatus.PENDING });
          await transcribed('later', { startedAt: minutes(-40) });

          await expect(
            service.claimTranscribed([], now),
          ).resolves.not.toBeNull();
        });
      });

      it('never gives the same call twice', async () => {
        await transcribed('one');

        const claimed = await Promise.all([
          service.claimTranscribed(['4550'], now),
          service.claimTranscribed(['4550'], now),
        ]);

        expect(claimed.filter(Boolean)).toHaveLength(1);
      });

      // both claims read the call as transcribed before either writes: only the
      // condition of `updateMany` decides (see claimNext above)
      it('gives the call to one of two claims that both read it as transcribed', async () => {
        const row = await transcribed('one');
        const found = { ...row, transcript: { callId: row.id, text: 'text' } };
        vi.spyOn(db.prisma.call, 'findUnique').mockResolvedValue(
          found as never,
        );

        const claimed = await Promise.all([
          service.claimTranscribed(['4550'], now),
          service.claimTranscribed(['4550'], now),
        ]);

        expect(claimed.filter(Boolean)).toHaveLength(1);
        await expect(find('one')).resolves.toMatchObject({
          procStatus: ProcStatus.SUMMARIZING,
        });
      });

      it('gives null as the text of a call without a transcript', async () => {
        await insert('bare', { procStatus: ProcStatus.TRANSCRIBED });

        await expect(
          service.claimTranscribed(['4550'], now),
        ).resolves.toMatchObject({
          text: null,
        });
      });
    });

    describe('finish (TEL-5.5)', () => {
      const PHONE = '380000000001';

      const claim = async (
        unitalkCallId = 'one',
        override: Partial<Prisma.CallUncheckedCreateInput> = {},
      ) => {
        await transcribed(unitalkCallId, {
          attempts: 1,
          error: 'old',
          ...override,
        });
        const claimed = await service.claimTranscribed(['4550'], now);
        return claimed!.call;
      };

      const ticketOf = (id: number) =>
        db.prisma.ticket.findUniqueOrThrow({
          where: { id },
          include: { products: true },
        });

      const idOf = async (unitalkCallId: string) =>
        (await find(unitalkCallId)).ticketId!;

      const refs = async () => {
        const [a, b, c] = await Promise.all(
          ['Продукт А', 'Продукт Б', 'Продукт В'].map((name) =>
            db.prisma.product.create({ data: { name } }),
          ),
        );
        const [t1, t2] = await Promise.all(
          ['Тип 1', 'Тип 2'].map((name) =>
            db.prisma.requestType.create({ data: { name } }),
          ),
        );
        return { a: a!, b: b!, c: c!, t1: t1!, t2: t2! };
      };

      const existing = (override: Partial<Prisma.TicketUncheckedCreateInput>) =>
        db.prisma.ticket.create({
          data: {
            contact: PHONE,
            summary: 'Старе звернення',
            openedAt: minutes(-120),
            lastCallAt: minutes(-120),
            isTechnical: false,
            ...override,
          },
        });

      it('creates a ticket for the first call and marks the call done', async () => {
        const call = await claim();

        await expect(service.finish(call, note, minutes(1))).resolves.toBe(
          true,
        );

        const done = await find('one');
        expect(done).toMatchObject({
          procStatus: ProcStatus.DONE,
          hasContent: true,
          callSummary: 'Клієнт питає про ПДВ',
          isTechnical: true,
          processedAt: minutes(1),
          error: null,
          processingStartedAt: null,
          nextAttemptAt: null,
        });
        await expect(ticketOf(done.ticketId!)).resolves.toMatchObject({
          contact: PHONE,
          summary: 'Питання про ПДВ',
          status: TicketStatus.IN_PROGRESS,
          openedAt: minutes(-60),
          lastCallAt: minutes(-60),
          closedAt: null,
          updatedAt: minutes(1),
          isTechnical: true,
          requestTypeId: null,
          products: [],
        });
        await expect(db.prisma.ticket.count()).resolves.toBe(1);
        await expect(db.prisma.callTranscript.count()).resolves.toBe(1);
      });

      it('takes the summary of a new ticket from the call when the model leaves it empty (D-63)', async () => {
        const call = await claim();

        await service.finish(call, { ...note, ticket_summary: '  ' });

        const ticket = await ticketOf(await idOf('one'));
        expect(ticket.summary).toBe('Клієнт питає про ПДВ');
      });

      it('keeps the summary of a candidate when the model returns an empty one (D-63)', async () => {
        const kept = await existing({});
        const call = await claim('one');

        await service.finish(call, {
          ...note,
          ticket_id: kept.id,
          ticket_summary: '',
          ticket_status: 'TASK_ASSIGNED',
        });

        expect(await idOf('one')).toBe(kept.id);
        await expect(ticketOf(kept.id)).resolves.toMatchObject({
          summary: 'Старе звернення',
          status: TicketStatus.TASK_ASSIGNED,
        });
      });

      it('writes the categories of the first call', async () => {
        const { a, b, t1 } = await refs();
        const call = await claim();

        await service.finish(call, {
          ...note,
          products: ['Продукт А', 'Продукт Б'],
          request_type: 'Тип 1',
        });

        const ticket = await ticketOf(await idOf('one'));
        expect(ticket.requestTypeId).toBe(t1.id);
        expect(
          ticket.products.map((link) => link.productId).sort((x, y) => x - y),
        ).toEqual([a.id, b.id].sort((x, y) => x - y));
      });

      it('updates the same ticket with the second call: one ticket_id for both', async () => {
        const { b, c, t1, t2 } = await refs();
        const first = await claim('first', { startedAt: minutes(-60) });
        await service.finish(
          first,
          {
            ...note,
            is_technical: false,
            products: ['Продукт А', 'Продукт Б'],
            request_type: 'Тип 1',
          },
          minutes(1),
        );
        const ticketId = await idOf('first');
        await transcribed('second', { startedAt: minutes(-30) });
        const second = (await service.claimTranscribed(['4550'], minutes(2)))!
          .call;

        await service.finish(
          second,
          {
            ...note,
            ticket_id: ticketId,
            ticket_summary: 'Нова суть',
            ticket_status: 'TASK_ASSIGNED',
            is_technical: true,
            products: ['Продукт Б', 'Продукт В'],
            request_type: 'Тип 2',
          },
          minutes(3),
        );

        expect(await idOf('second')).toBe(ticketId);
        await expect(db.prisma.ticket.count()).resolves.toBe(1);
        const ticket = await ticketOf(ticketId);
        expect(ticket).toMatchObject({
          summary: 'Нова суть',
          status: TicketStatus.TASK_ASSIGNED,
          openedAt: minutes(-60),
          lastCallAt: minutes(-30),
          closedAt: null,
          updatedAt: minutes(3),
          isTechnical: true,
          requestTypeId: t2.id,
        });
        expect(ticket.requestTypeId).not.toBe(t1.id);
        expect(
          ticket.products.map((link) => link.productId).sort((x, y) => x - y),
        ).toEqual([b.id, c.id].sort((x, y) => x - y));
      });

      it('keeps a ticket technical when a later call is not, and a type the call did not name is dropped', async () => {
        const { t1 } = await refs();
        const open = await existing({
          isTechnical: true,
          requestTypeId: t1.id,
        });
        const call = await claim();

        await service.finish(call, {
          ...note,
          ticket_id: open.id,
          is_technical: false,
        });

        await expect(ticketOf(open.id)).resolves.toMatchObject({
          isTechnical: true,
          requestTypeId: null,
        });
      });

      it('does not move the last call time back for a call processed out of order (D-22)', async () => {
        const open = await existing({ lastCallAt: minutes(-10) });
        const call = await claim('one', { startedAt: minutes(-60) });

        await service.finish(call, { ...note, ticket_id: open.id });

        await expect(ticketOf(open.id)).resolves.toMatchObject({
          lastCallAt: minutes(-10),
          openedAt: minutes(-120),
        });
      });

      it('sets closed_at to the call time when the ticket becomes DONE, and clears it otherwise', async () => {
        const open = await existing({});
        const call = await claim('one', { startedAt: minutes(-30) });

        await service.finish(call, {
          ...note,
          ticket_id: open.id,
          ticket_status: 'DONE',
        });

        await expect(ticketOf(open.id)).resolves.toMatchObject({
          status: TicketStatus.DONE,
          closedAt: minutes(-30),
        });
      });

      it('keeps closed_at equal to last_call_at when a call processed out of order closes the ticket (D-22, D-60)', async () => {
        const open = await existing({ lastCallAt: minutes(-10) });
        const call = await claim('one', { startedAt: minutes(-60) });

        await service.finish(call, {
          ...note,
          ticket_id: open.id,
          ticket_status: 'DONE',
        });

        await expect(ticketOf(open.id)).resolves.toMatchObject({
          lastCallAt: minutes(-10),
          closedAt: minutes(-10),
        });
      });

      it('creates a ticket already closed when the first call ends it', async () => {
        const call = await claim('one', { startedAt: minutes(-30) });

        await service.finish(call, { ...note, ticket_status: 'DONE' });

        await expect(ticketOf(await idOf('one'))).resolves.toMatchObject({
          status: TicketStatus.DONE,
          closedAt: minutes(-30),
        });
      });

      it('creates a new ticket for null while another one of the phone is open', async () => {
        const open = await existing({});
        const call = await claim();

        await service.finish(call, { ...note, ticket_id: null });

        const newId = await idOf('one');
        expect(newId).not.toBe(open.id);
        await expect(db.prisma.ticket.count()).resolves.toBe(2);
        await expect(ticketOf(open.id)).resolves.toMatchObject({
          summary: 'Старе звернення',
        });
      });

      it('creates a new ticket when the chosen one is gone', async () => {
        const call = await claim();

        await service.finish(call, { ...note, ticket_id: 999 });

        await expect(db.prisma.ticket.count()).resolves.toBe(1);
        expect(await idOf('one')).not.toBe(999);
      });

      it('appends a call on the same matter to a closed ticket and keeps it closed (D-60)', async () => {
        const closed = await existing({
          status: TicketStatus.DONE,
          closedAt: minutes(-100),
          updatedAt: minutes(-100),
        });
        const call = await claim('one', { startedAt: minutes(-30) });

        await service.finish(
          call,
          {
            ...note,
            ticket_id: closed.id,
            ticket_summary: 'Суть після повторного дзвінка',
            ticket_status: 'DONE',
          },
          now,
        );

        expect(await idOf('one')).toBe(closed.id);
        await expect(db.prisma.ticket.count()).resolves.toBe(1);
        await expect(ticketOf(closed.id)).resolves.toMatchObject({
          summary: 'Суть після повторного дзвінка',
          status: TicketStatus.DONE,
          closedAt: minutes(-30),
          updatedAt: now,
          lastCallAt: minutes(-30),
          openedAt: minutes(-120),
        });
      });

      it('reopens a closed ticket and clears closed_at when the model says it is not done (D-60)', async () => {
        const closed = await existing({
          status: TicketStatus.DONE,
          closedAt: minutes(-100),
        });
        const call = await claim();

        await service.finish(call, {
          ...note,
          ticket_id: closed.id,
          ticket_status: 'TASK_ASSIGNED',
        });

        expect(await idOf('one')).toBe(closed.id);
        await expect(ticketOf(closed.id)).resolves.toMatchObject({
          status: TicketStatus.TASK_ASSIGNED,
          closedAt: null,
        });
      });

      it('creates a new ticket for a new matter and leaves the closed one as it is (D-60)', async () => {
        const closed = await existing({
          status: TicketStatus.DONE,
          closedAt: minutes(-100),
          updatedAt: minutes(-100),
        });
        const call = await claim();

        await service.finish(call, { ...note, ticket_id: null }, now);

        expect(await idOf('one')).not.toBe(closed.id);
        await expect(db.prisma.ticket.count()).resolves.toBe(2);
        await expect(ticketOf(closed.id)).resolves.toMatchObject({
          summary: 'Старе звернення',
          status: TicketStatus.DONE,
          closedAt: minutes(-100),
          updatedAt: minutes(-100),
          lastCallAt: minutes(-120),
        });
      });

      it('creates a new ticket instead of changing a closed one of another phone (D-60)', async () => {
        const foreign = await existing({
          contact: '380000000002',
          status: TicketStatus.DONE,
          closedAt: minutes(-100),
        });
        const call = await claim();

        await service.finish(call, { ...note, ticket_id: foreign.id });

        expect(await idOf('one')).not.toBe(foreign.id);
        await expect(ticketOf(foreign.id)).resolves.toMatchObject({
          summary: 'Старе звернення',
          closedAt: minutes(-100),
        });
      });

      it('creates a new ticket instead of changing one of another phone', async () => {
        const foreign = await existing({ contact: '380000000002' });
        const call = await claim();

        await service.finish(call, { ...note, ticket_id: foreign.id });

        expect(await idOf('one')).not.toBe(foreign.id);
        await expect(ticketOf(foreign.id)).resolves.toMatchObject({
          summary: 'Старе звернення',
        });
      });

      describe('company of the ticket (D-62)', () => {
        const list = [
          { title: 'Тест ТОВ', edrpou: '12345678' },
          { title: 'Тест ФОП', edrpou: null },
        ];

        it('writes the chosen company of the list to a new ticket', async () => {
          const call = await claim();

          await service.finish(call, { ...note, company_index: 1 }, now, list);

          await expect(ticketOf(await idOf('one'))).resolves.toMatchObject({
            edrpou: '12345678',
            companyTitle: 'Тест ТОВ',
          });
        });

        it('writes a company without a code as a title only', async () => {
          const call = await claim();

          await service.finish(call, { ...note, company_index: 2 }, now, list);

          await expect(ticketOf(await idOf('one'))).resolves.toMatchObject({
            edrpou: null,
            companyTitle: 'Тест ФОП',
          });
        });

        it.each([
          ['null', null],
          ['zero', 0],
          ['past the list', 3],
          ['negative', -1],
          ['not an integer', 1.5],
        ])('writes no company for an index that is %s', async (_c, index) => {
          const call = await claim();

          await expect(
            service.finish(call, { ...note, company_index: index }, now, list),
          ).resolves.toBe(true);

          await expect(ticketOf(await idOf('one'))).resolves.toMatchObject({
            edrpou: null,
            companyTitle: null,
          });
        });

        it('writes no company when the list is empty, and does not fail', async () => {
          const call = await claim();

          await expect(
            service.finish(call, { ...note, company_index: 1 }, now, []),
          ).resolves.toBe(true);

          await expect(ticketOf(await idOf('one'))).resolves.toMatchObject({
            edrpou: null,
            companyTitle: null,
          });
        });

        it('replaces the company of an existing ticket when the model chose one', async () => {
          const old = await existing({
            edrpou: '87654321',
            companyTitle: 'Стара ТОВ',
          });
          const call = await claim();

          await service.finish(
            call,
            { ...note, ticket_id: old.id, company_index: 1 },
            now,
            list,
          );

          await expect(ticketOf(old.id)).resolves.toMatchObject({
            edrpou: '12345678',
            companyTitle: 'Тест ТОВ',
          });
        });

        it('keeps the known code when the same company comes without one', async () => {
          const old = await existing({
            edrpou: '87654321',
            companyTitle: 'Тест ФОП',
          });
          const call = await claim();

          await service.finish(
            call,
            { ...note, ticket_id: old.id, company_index: 2 },
            now,
            list,
          );

          await expect(ticketOf(old.id)).resolves.toMatchObject({
            edrpou: '87654321',
            companyTitle: 'Тест ФОП',
          });
        });

        it('keeps the company of an existing ticket when the model chose none', async () => {
          const old = await existing({
            edrpou: '87654321',
            companyTitle: 'Стара ТОВ',
          });
          const call = await claim();

          await service.finish(
            call,
            { ...note, ticket_id: old.id, company_index: null },
            now,
            list,
          );

          await expect(ticketOf(old.id)).resolves.toMatchObject({
            edrpou: '87654321',
            companyTitle: 'Стара ТОВ',
          });
        });

        it('keeps the company of an existing ticket for an index outside the list', async () => {
          const old = await existing({
            edrpou: '87654321',
            companyTitle: 'Стара ТОВ',
          });
          const call = await claim();

          await service.finish(
            call,
            { ...note, ticket_id: old.id, company_index: 7 },
            now,
            list,
          );

          await expect(ticketOf(old.id)).resolves.toMatchObject({
            edrpou: '87654321',
            companyTitle: 'Стара ТОВ',
          });
        });

        it('never stores a code that is not in our list (the model gave only a number)', async () => {
          const call = await claim();

          await service.finish(
            call,
            {
              ...note,
              company_index: 99,
              // a field the model might add: the writer does not read it
              ...({ edrpou: '99999999' } as object),
            },
            now,
            list,
          );

          const ticket = await ticketOf(await idOf('one'));
          expect(ticket.edrpou).toBeNull();
          expect(ticket.companyTitle).toBeNull();
        });
      });

      it('writes nothing when the ticket fails after it was written (invariant 6)', async () => {
        const prisma = db.prisma as unknown as PrismaService;
        const real = new TicketsService(prisma, {
          get: () => 14,
        } as unknown as ConfigService<Env, true>);
        const failing = new CallsService(prisma, {
          apply: async (...args: Parameters<TicketsService['apply']>) => {
            await real.apply(...args);
            throw new Error('boom');
          },
        } as unknown as TicketsService);
        const call = await claim();

        await expect(failing.finish(call, note)).rejects.toThrow('boom');

        await expect(find('one')).resolves.toMatchObject({
          procStatus: ProcStatus.SUMMARIZING,
          hasContent: null,
          callSummary: null,
          processedAt: null,
          ticketId: null,
        });
        await expect(db.prisma.ticket.count()).resolves.toBe(0);
      });

      it('writes nothing when a product is not in the reference', async () => {
        await refs();
        const open = await existing({});
        const call = await claim();

        await expect(
          service.finish(call, {
            ...note,
            ticket_id: open.id,
            products: ['Продукт А', 'Вигаданий'],
          }),
        ).rejects.toThrow('product is not in the reference');

        await expect(find('one')).resolves.toMatchObject({
          procStatus: ProcStatus.SUMMARIZING,
          ticketId: null,
        });
        await expect(ticketOf(open.id)).resolves.toMatchObject({
          summary: 'Старе звернення',
          products: [],
        });
      });

      it('writes nothing when the request type is not in the reference', async () => {
        const call = await claim();

        await expect(
          service.finish(call, { ...note, request_type: 'Вигаданий' }),
        ).rejects.toThrow('request type is not in the reference');

        await expect(db.prisma.ticket.count()).resolves.toBe(0);
        await expect(find('one')).resolves.toMatchObject({
          procStatus: ProcStatus.SUMMARIZING,
        });
      });

      it('finishes a call without content and does not touch the tickets of the phone (D-23)', async () => {
        const open = await existing({});
        const call = await claim();

        await service.finish(
          call,
          { ...noContent, ticket_id: open.id, ticket_summary: 'Не писати' },
          minutes(1),
        );

        await expect(find('one')).resolves.toMatchObject({
          procStatus: ProcStatus.DONE,
          hasContent: false,
          callSummary: '',
          isTechnical: false,
          ticketId: null,
        });
        await expect(db.prisma.ticket.count()).resolves.toBe(1);
        await expect(ticketOf(open.id)).resolves.toMatchObject({
          summary: 'Старе звернення',
          status: TicketStatus.IN_PROGRESS,
          updatedAt: open.updatedAt,
          lastCallAt: minutes(-120),
        });
      });

      it('fails a call with content that has no phone or start time', async () => {
        const call = await claim('one', { phone: null });

        await expect(service.finish(call, note)).rejects.toThrow(
          'call has no phone or start time',
        );

        await expect(find('one')).resolves.toMatchObject({
          procStatus: ProcStatus.SUMMARIZING,
        });
        await expect(db.prisma.ticket.count()).resolves.toBe(0);
      });

      it('ignores a late result of an attempt that was released, without a ticket', async () => {
        const call = await claim();
        await service.releaseStale(minutes(11));

        await expect(service.finish(call, note)).resolves.toBe(false);

        await expect(find('one')).resolves.toMatchObject({
          procStatus: ProcStatus.TRANSCRIBED,
          hasContent: null,
          callSummary: null,
          error: 'interrupted',
          ticketId: null,
        });
        await expect(db.prisma.ticket.count()).resolves.toBe(0);
      });

      it('ignores a late result after the call was claimed again, without a ticket', async () => {
        const call = await claim();
        await service.releaseStale(minutes(11));
        await service.claimTranscribed(['4550'], minutes(22));

        await service.finish(call, note);

        await expect(find('one')).resolves.toMatchObject({
          procStatus: ProcStatus.SUMMARIZING,
          processingStartedAt: minutes(22),
          hasContent: null,
        });
        await expect(db.prisma.ticket.count()).resolves.toBe(0);
      });
    });

    it('returns a hung summarizing call to transcribed with its transcript', async () => {
      const call = await transcribed('hung');
      await service.claimTranscribed(['4550'], minutes(-11));

      await expect(service.releaseStale(now)).resolves.toBe(1);

      await expect(find('hung')).resolves.toMatchObject({
        procStatus: ProcStatus.TRANSCRIBED,
        attempts: 1,
        processingStartedAt: null,
        nextAttemptAt: minutes(5),
      });
      await expect(
        db.prisma.callTranscript.findUnique({ where: { callId: call.id } }),
      ).resolves.toMatchObject({ text: 'text of hung' });
    });

    it('postpones a summarizing call without using up an attempt', async () => {
      await transcribed('one');
      const claimed = await service.claimTranscribed(['4550'], now);

      await service.postpone(claimed!.call, 'llm unavailable', now);

      await expect(find('one')).resolves.toMatchObject({
        procStatus: ProcStatus.TRANSCRIBED,
        attempts: 0,
        nextAttemptAt: minutes(1),
      });
    });

    it('fails after the third attempt and keeps the transcript', async () => {
      const call = await transcribed('one', { attempts: 2 });
      const claimed = await service.claimTranscribed(['4550'], now);

      await service.retryLater(claimed!.call, 'boom', now);

      await expect(find('one')).resolves.toMatchObject({
        procStatus: ProcStatus.FAILED,
        attempts: 3,
        error: 'boom',
        nextAttemptAt: null,
      });
      await expect(
        db.prisma.callTranscript.findUnique({ where: { callId: call.id } }),
      ).resolves.toMatchObject({ text: 'text of one' });
    });
  });
});
