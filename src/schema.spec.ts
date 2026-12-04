import { DataSource } from 'typeorm';
import { CallTranscript } from './calls/call-transcript.entity.js';
import { Call, ProcStatus } from './calls/call.entity.js';
import {
  ManualField,
  RequestManualField,
} from './requests/request-manual-field.entity.js';
import { RequestStatus, SupportRequest } from './requests/requests.entity.js';
import { entities } from './database/entities.js';
import { migrations } from './database/migrations.js';

describe('database schema', () => {
  let db: DataSource;

  beforeEach(async () => {
    db = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities,
      synchronize: false,
      migrationsRun: true,
      migrations,
    });
    await db.initialize();
  });

  afterEach(async () => {
    await db.destroy();
  });

  // anonymized fixtures only
  const insertCall = (override: Partial<Call> = {}) =>
    db.getRepository(Call).save({
      unitalkCallId: '1000000001',
      startedAt: new Date('2026-01-15T08:00:00Z'),
      phone: '380000000001',
      durationSec: 5,
      rawPayload: { event: 'CALL_END' },
      ...override,
    });

  const insertRequest = () =>
    db.getRepository(SupportRequest).save({
      openedAt: '2026-01-15',
      summary: 'Тестове звернення',
      contact: '380000000001',
      responsible: '4550',
      updatedAt: new Date('2026-01-15T08:00:00Z'),
    });

  it('has a migration for every entity change', async () => {
    // the SQL that synchronize would run to bring the schema up to the entities
    const { upQueries } = await db.driver.createSchemaBuilder().log();

    expect(upQueries.map(({ query }) => query)).toEqual([]);
  });

  it('applies queue and status defaults', async () => {
    const { id: callId } = await insertCall();
    const { id: requestId } = await insertRequest();

    await expect(
      db.getRepository(Call).findOneByOrFail({ id: callId }),
    ).resolves.toMatchObject({ procStatus: ProcStatus.PENDING, attempts: 0 });
    await expect(
      db.getRepository(SupportRequest).findOneByOrFail({ id: requestId }),
    ).resolves.toMatchObject({ status: RequestStatus.IN_PROGRESS });
  });

  it('rejects a second call with the same UniTalk id (FR-2)', async () => {
    await insertCall();

    await expect(insertCall()).rejects.toThrow(/UNIQUE/);
  });

  it('deletes the transcript together with its call', async () => {
    const call = await insertCall();
    const transcripts = db.getRepository(CallTranscript);
    await transcripts.insert({ callId: call.id, text: 'Тестовий текст' });

    await db.getRepository(Call).delete(call.id);

    await expect(transcripts.count()).resolves.toBe(0);
  });

  it('rejects a transcript without an existing call', async () => {
    await expect(
      db.getRepository(CallTranscript).insert({ callId: 999, text: 'x' }),
    ).rejects.toThrow(/FOREIGN KEY/);
  });

  it('keeps the call when its request is deleted', async () => {
    const request = await insertRequest();
    const { id } = await insertCall({ request });

    await db.getRepository(SupportRequest).delete(request.id);

    await expect(
      db.getRepository(Call).findOneOrFail({
        where: { id },
        relations: { request: true },
      }),
    ).resolves.toMatchObject({ request: null });
  });

  it('stores each manual field once and deletes it with the request', async () => {
    const request = await insertRequest();
    const manualFields = db.getRepository(RequestManualField);
    const row = { requestId: request.id, field: ManualField.SUMMARY };
    await manualFields.insert(row);

    await expect(manualFields.insert(row)).rejects.toThrow(/UNIQUE/);

    await db.getRepository(SupportRequest).delete(request.id);
    await expect(manualFields.count()).resolves.toBe(0);
  });
});
