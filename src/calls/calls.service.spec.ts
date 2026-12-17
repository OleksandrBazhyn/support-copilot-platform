import { DataSource } from 'typeorm';
import { entities } from '../database/entities.js';
import { migrations } from '../database/migrations.js';
import { CallTranscript } from './call-transcript.entity.js';
import { Call, ProcStatus } from './call.entity.js';
import { CallsService } from './calls.service.js';

describe('CallsService queue', () => {
  let db: DataSource;
  let service: CallsService;
  const now = new Date('2026-01-15T10:00:00Z');
  const minutes = (count: number) => new Date(now.getTime() + count * 60_000);

  beforeEach(async () => {
    db = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities,
      migrations,
      migrationsRun: true,
    });
    await db.initialize();
    service = new CallsService(db.getRepository(Call));
  });

  afterEach(async () => {
    await db.destroy();
  });

  // anonymized fixtures only
  const insert = (unitalkCallId: string, override: Partial<Call> = {}) =>
    db.getRepository(Call).save({
      unitalkCallId,
      startedAt: minutes(-60),
      phone: '380000000001',
      durationSec: 5,
      rawPayload: {},
      operator: '4550',
      ...override,
    });

  const find = (unitalkCallId: string) =>
    db.getRepository(Call).findOneByOrFail({ unitalkCallId });

  it('claims the oldest pending call and marks it processing', async () => {
    await insert('newer', { startedAt: minutes(-5) });
    await insert('older', { startedAt: minutes(-30) });

    await expect(service.claimNext(['4550'], now)).resolves.toMatchObject({
      unitalkCallId: 'older',
    });
    await expect(find('older')).resolves.toMatchObject({
      procStatus: ProcStatus.PROCESSING,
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
    ).resolves.toMatchObject({
      unitalkCallId: 'retry',
    });
  });

  it('ignores calls that are not pending', async () => {
    await insert('done', { procStatus: ProcStatus.DONE });
    await insert('failed', { procStatus: ProcStatus.FAILED });

    await expect(service.claimNext(['4550'], now)).resolves.toBeNull();
  });

  it('releases only calls processing for over 10 minutes (FR-9)', async () => {
    const processing = ProcStatus.PROCESSING;
    await insert('stale', {
      procStatus: processing,
      processingStartedAt: minutes(-11),
    });
    await insert('fresh', {
      procStatus: processing,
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
      procStatus: processing,
    });
  });

  it("never claims another operator's call", async () => {
    await insert('foreign', { operator: '1205' });
    await insert('unknown', { operator: null });

    await expect(service.claimNext(['4550'], now)).resolves.toBeNull();
  });

  it('gives up after the third attempt (FR-8)', async () => {
    const call = await insert('broken', { attempts: 2 });

    await service.retryLater(call, 'boom', now);

    await expect(find('broken')).resolves.toMatchObject({
      procStatus: ProcStatus.FAILED,
      attempts: 3,
      error: 'boom',
      nextAttemptAt: null,
    });
  });

  it('stores the transcript and marks the call done, also on a rerun', async () => {
    const call = await insert('one', { error: 'old' });

    await service.complete(call, 'first', now);
    await service.complete(call, 'second', now);

    await expect(find('one')).resolves.toMatchObject({
      procStatus: ProcStatus.DONE,
      processedAt: now,
      error: null,
    });
    await expect(
      db.getRepository(CallTranscript).find(),
    ).resolves.toMatchObject([{ callId: call.id, text: 'second' }]);
  });

  it('postpones without using up an attempt', async () => {
    const call = await insert('one');

    await service.postpone(call, 'whisper unavailable', now);

    await expect(find('one')).resolves.toMatchObject({
      procStatus: ProcStatus.PENDING,
      attempts: 0,
      nextAttemptAt: minutes(1),
    });
  });
});
