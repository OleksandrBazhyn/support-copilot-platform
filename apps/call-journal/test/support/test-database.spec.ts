import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { createTestDatabase, type TestDatabase } from './test-database.js';

describe('createTestDatabase', () => {
  let db: TestDatabase;

  beforeEach(async () => {
    db = await createTestDatabase();
  });

  afterEach(async () => {
    await db.cleanup();
  });

  it('has the tables from the migrations', async () => {
    const call = await db.prisma.call.create({
      data: { unitalkCallId: '1000000001', rawPayload: {} },
    });

    const found = await db.prisma.call.findUnique({ where: { id: call.id } });

    expect(found?.procStatus).toBe('PENDING');
    expect(await db.prisma.ticket.count()).toBe(0);
    expect(await db.prisma.callTranscript.count()).toBe(0);
  });

  it('enforces the unique unitalk_call_id from the migration', async () => {
    const data = { unitalkCallId: '1000000002', rawPayload: {} };
    await db.prisma.call.create({ data });

    await expect(db.prisma.call.create({ data })).rejects.toMatchObject({
      code: 'P2002',
    });
  });

  it('gives every test its own empty database', async () => {
    const other = await createTestDatabase();

    await db.prisma.call.create({
      data: { unitalkCallId: '1000000003', rawPayload: {} },
    });

    expect(await other.prisma.call.count()).toBe(0);
    await other.cleanup();
  });

  it('removes its files on cleanup', async () => {
    const extra = await createTestDatabase();
    expect(existsSync(extra.file)).toBe(true);

    await extra.cleanup();

    expect(existsSync(dirname(extra.file))).toBe(false);
  });
});
