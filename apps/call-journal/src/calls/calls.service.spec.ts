import { InternalServerErrorException } from '@nestjs/common';
import {
  createTestDatabase,
  type TestDatabase,
} from '../../test/support/test-database.js';
import { type Prisma, ProcStatus } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { CallsService } from './calls.service.js';

describe('CallsService queue', () => {
  let db: TestDatabase;
  let service: CallsService;
  const now = new Date('2026-01-15T10:00:00Z');
  const minutes = (count: number) => new Date(now.getTime() + count * 60_000);

  beforeEach(async () => {
    db = await createTestDatabase();
    service = new CallsService(db.prisma as unknown as PrismaService);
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
});
