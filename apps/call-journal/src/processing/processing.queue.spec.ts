import type { ConfigService } from '@nestjs/config';
import {
  createTestDatabase,
  type TestDatabase,
} from '../../test/support/test-database.js';
import { CallsService } from '../calls/calls.service.js';
import type { Env } from '../config/env.validation.js';
import { ProcStatus } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { LlmUnavailableError, ProcessingError } from './processing.errors.js';
import { ProcessingService } from './processing.service.js';

// the whole queue on a real database: only the two providers are fakes
describe('ProcessingService queue (TEL-4.2)', () => {
  let db: TestDatabase;
  let service: ProcessingService;
  const statusOf = async (unitalkCallId: string) =>
    (await db.prisma.call.findUniqueOrThrow({ where: { unitalkCallId } }))
      .procStatus;
  const note = {
    has_content: true,
    call_summary: 'Клієнт питає про ПДВ',
    is_technical: true,
  };
  const transcriber = { transcribe: vi.fn() };
  const llm = { writeNote: vi.fn(), analyzeCall: vi.fn() };

  const insert = (unitalkCallId: string, receivedAt: Date, extra = {}) =>
    db.prisma.call.create({
      data: {
        unitalkCallId,
        receivedAt,
        phone: '380000000001',
        durationSec: 5,
        operator: '4550',
        rawPayload: { call: { link: 'https://api.unitalk.cloud/demo' } },
        ...extra,
      },
    });

  beforeEach(async () => {
    vi.resetAllMocks();
    db = await createTestDatabase();
    service = new ProcessingService(
      new CallsService(db.prisma as unknown as PrismaService),
      {
        get: (key: string) => (key === 'PROCESSING_ENABLED' ? true : ['4550']),
      } as unknown as ConfigService<Env, true>,
      transcriber,
      llm,
    );
    transcriber.transcribe.mockResolvedValue('Тестовий текст');
    llm.writeNote.mockResolvedValue(note);
  });

  afterEach(async () => {
    await db.cleanup();
  });

  it('moves a call pending → transcribing → transcribed → summarizing → done', async () => {
    await insert('one', new Date('2026-01-15T09:00:00Z'));
    const seen: ProcStatus[] = [await statusOf('one')];
    transcriber.transcribe.mockImplementation(async () => {
      seen.push(await statusOf('one'));
      return 'Тестовий текст';
    });
    llm.writeNote.mockImplementation(async () => {
      seen.push(await statusOf('one'));
      return note;
    });

    await service.tick();
    seen.push(await statusOf('one'));
    await service.tick();
    seen.push(await statusOf('one'));

    expect(seen).toEqual([
      ProcStatus.PENDING,
      ProcStatus.TRANSCRIBING,
      ProcStatus.TRANSCRIBED,
      ProcStatus.SUMMARIZING,
      ProcStatus.DONE,
    ]);
    expect(llm.writeNote).toHaveBeenCalledWith('Тестовий текст');
    await expect(
      db.prisma.call.findUniqueOrThrow({ where: { unitalkCallId: 'one' } }),
    ).resolves.toMatchObject({
      hasContent: true,
      callSummary: 'Клієнт питає про ПДВ',
      isTechnical: true,
      ticketId: null,
    });
  });

  it('takes a transcribed call before an older pending one', async () => {
    await insert('pending', new Date('2026-01-15T08:00:00Z'));
    await insert('ready', new Date('2026-01-15T09:00:00Z'), {
      procStatus: ProcStatus.TRANSCRIBED,
    });
    await db.prisma.callTranscript.create({
      data: {
        callId: (
          await db.prisma.call.findUniqueOrThrow({
            where: { unitalkCallId: 'ready' },
          })
        ).id,
        text: 'Тестовий текст',
      },
    });

    await service.tick();

    expect(await statusOf('ready')).toBe(ProcStatus.DONE);
    expect(await statusOf('pending')).toBe(ProcStatus.PENDING);
    expect(transcriber.transcribe).not.toHaveBeenCalled();
  });

  it('finishes a call with an empty transcript without the LLM', async () => {
    transcriber.transcribe.mockResolvedValue('');
    await insert('silent', new Date('2026-01-15T09:00:00Z'));

    await service.tick();
    await service.tick();

    expect(llm.writeNote).not.toHaveBeenCalled();
    await expect(
      db.prisma.call.findUniqueOrThrow({ where: { unitalkCallId: 'silent' } }),
    ).resolves.toMatchObject({
      procStatus: ProcStatus.DONE,
      hasContent: false,
      isTechnical: false,
      callSummary: '',
    });
  });

  it.each([
    ['fails', new ProcessingError('invalid answer'), 1],
    ['is unavailable', new LlmUnavailableError('llm unavailable'), 0],
  ])(
    'keeps the transcript and does not transcribe again when the LLM %s',
    async (_c, error, attempts) => {
      llm.writeNote.mockRejectedValue(error);
      await insert('one', new Date('2026-01-15T09:00:00Z'));

      await service.tick();
      await service.tick();

      expect(await statusOf('one')).toBe(ProcStatus.TRANSCRIBED);
      await expect(
        db.prisma.call.findUniqueOrThrow({ where: { unitalkCallId: 'one' } }),
      ).resolves.toMatchObject({ attempts, error: error.message });
      await expect(db.prisma.callTranscript.findMany()).resolves.toMatchObject([
        { text: 'Тестовий текст' },
      ]);
      expect(transcriber.transcribe).toHaveBeenCalledTimes(1);
      // the pause has not passed: nothing is claimed
      await service.tick();
      expect(llm.writeNote).toHaveBeenCalledTimes(1);
    },
  );
});
