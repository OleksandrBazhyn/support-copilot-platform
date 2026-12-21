import {
  createTestDatabase,
  type TestDatabase,
} from '../test/support/test-database.js';
import { ProcStatus, TicketStatus } from './generated/prisma/client.js';

describe('database schema', () => {
  let db: TestDatabase;

  beforeEach(async () => {
    db = await createTestDatabase();
  });

  afterEach(async () => {
    await db.cleanup();
  });

  // anonymized fixtures only
  const insertCall = (ticketId?: number) =>
    db.prisma.call.create({
      data: {
        unitalkCallId: '1000000001',
        rawPayload: { event: 'CALL_END' },
        ticketId,
      },
    });

  const insertTicket = () =>
    db.prisma.ticket.create({
      data: {
        contact: '380000000001',
        summary: 'Тестове звернення',
        openedAt: new Date('2026-01-15T08:00:00Z'),
        lastCallAt: new Date('2026-01-15T08:00:00Z'),
        isTechnical: false,
      },
    });

  it('applies queue and status defaults', async () => {
    const { id: callId } = await insertCall();
    const { id: ticketId } = await insertTicket();

    await expect(
      db.prisma.call.findUniqueOrThrow({ where: { id: callId } }),
    ).resolves.toMatchObject({
      procStatus: ProcStatus.PENDING,
      attempts: 0,
      startedAt: null,
      phone: null,
    });
    await expect(
      db.prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } }),
    ).resolves.toMatchObject({ status: TicketStatus.IN_PROGRESS });
  });

  it('rejects a second call with the same UniTalk id (FR-2)', async () => {
    await insertCall();

    await expect(insertCall()).rejects.toMatchObject({ code: 'P2002' });
  });

  it('deletes the transcript together with its call', async () => {
    const call = await insertCall();
    await db.prisma.callTranscript.create({
      data: { callId: call.id, text: 'Тестовий текст' },
    });

    await db.prisma.call.delete({ where: { id: call.id } });

    await expect(db.prisma.callTranscript.count()).resolves.toBe(0);
  });

  it('rejects a transcript without an existing call', async () => {
    await expect(
      db.prisma.callTranscript.create({ data: { callId: 999, text: 'x' } }),
    ).rejects.toMatchObject({ code: 'P2003' });
  });

  it('keeps the call when its ticket is deleted', async () => {
    const ticket = await insertTicket();
    const { id } = await insertCall(ticket.id);

    await db.prisma.ticket.delete({ where: { id: ticket.id } });

    await expect(
      db.prisma.call.findUniqueOrThrow({ where: { id } }),
    ).resolves.toMatchObject({ ticketId: null });
  });
});
