import type { ConfigService } from '@nestjs/config';
import {
  createTestDatabase,
  type TestDatabase,
} from '../../test/support/test-database.js';
import { CallsService } from '../calls/calls.service.js';
import type { Env } from '../config/env.validation.js';
import { ProcStatus } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { TicketsService } from '../tickets/tickets.service.js';
import type { CallAnalysis } from './llm.provider.js';
import {
  CompaniesUnavailableError,
  LlmUnavailableError,
  ProcessingError,
  TranscriberUnavailableError,
} from './processing.errors.js';
import { ProcessingService } from './processing.service.js';

// the whole queue on a real database: only the two providers are fakes
describe('ProcessingService queue (TEL-4.2)', () => {
  let db: TestDatabase;
  let service: ProcessingService;
  const statusOf = async (unitalkCallId: string) =>
    (await db.prisma.call.findUniqueOrThrow({ where: { unitalkCallId } }))
      .procStatus;
  const analysis: CallAnalysis = {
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
  const transcriber = { transcribe: vi.fn() };
  const llm = { writeNote: vi.fn(), analyzeCall: vi.fn() };
  const companies = { companiesByPhone: vi.fn() };

  const insert = (unitalkCallId: string, receivedAt: Date, extra = {}) =>
    db.prisma.call.create({
      data: {
        unitalkCallId,
        receivedAt,
        startedAt: receivedAt,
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
    const prisma = db.prisma as unknown as PrismaService;
    const config = {
      get: (key: string) =>
        key === 'PROCESSING_ENABLED'
          ? true
          : key === 'TICKET_CANDIDATE_DAYS'
            ? 14
            : key === 'MIN_TRANSCRIBE_SEC'
              ? 3
              : ['4550'],
    } as unknown as ConfigService<Env, true>;
    const tickets = new TicketsService(prisma, config);
    service = new ProcessingService(
      new CallsService(prisma, tickets),
      config,
      transcriber,
      llm,
      tickets,
      companies,
    );
    transcriber.transcribe.mockResolvedValue('Тестовий текст');
    llm.analyzeCall.mockResolvedValue(analysis);
    companies.companiesByPhone.mockResolvedValue([]);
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
    llm.analyzeCall.mockImplementation(async () => {
      seen.push(await statusOf('one'));
      return analysis;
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
    // the reference lists are seeded by the migrations
    expect(llm.analyzeCall).toHaveBeenCalledWith({
      transcript: 'Тестовий текст',
      candidates: [],
      products: expect.arrayContaining([
        { name: 'Звітність', description: expect.any(String) },
      ]),
      requestTypes: expect.arrayContaining([expect.any(String)]),
      companies: [],
    });
    const done = await db.prisma.call.findUniqueOrThrow({
      where: { unitalkCallId: 'one' },
    });
    expect(done).toMatchObject({
      hasContent: true,
      callSummary: 'Клієнт питає про ПДВ',
      isTechnical: true,
    });
    await expect(
      db.prisma.ticket.findUniqueOrThrow({ where: { id: done.ticketId! } }),
    ).resolves.toMatchObject({
      contact: '380000000001',
      summary: 'Питання про ПДВ',
    });
  });

  it('takes a transcribed call before an older pending one', async () => {
    // another phone: the calls of one phone go in the order of time (D-22)
    await insert('pending', new Date('2026-01-15T08:00:00Z'), {
      phone: '380000000002',
    });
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

    expect(llm.analyzeCall).not.toHaveBeenCalled();
    await expect(
      db.prisma.call.findUniqueOrThrow({ where: { unitalkCallId: 'silent' } }),
    ).resolves.toMatchObject({
      procStatus: ProcStatus.DONE,
      hasContent: false,
      isTechnical: false,
      callSummary: '',
      ticketId: null,
    });
    await expect(db.prisma.ticket.count()).resolves.toBe(0);
  });

  it.each([
    ['fails', new ProcessingError('invalid answer'), 1],
    ['is unavailable', new LlmUnavailableError('llm unavailable'), 0],
  ])(
    'keeps the transcript and does not transcribe again when the LLM %s',
    async (_c, error, attempts) => {
      llm.analyzeCall.mockRejectedValue(error);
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
      expect(llm.analyzeCall).toHaveBeenCalledTimes(1);
    },
  );

  it('writes the company the model chose from the gateway list, not the one it names (D-62)', async () => {
    companies.companiesByPhone.mockResolvedValue([
      { title: 'Тест ТОВ', edrpou: '12345678' },
    ]);
    llm.analyzeCall.mockResolvedValue({ ...analysis, company_index: 1 });
    await insert('one', new Date('2026-01-15T09:00:00Z'));

    await service.tick();
    await service.tick();

    expect(companies.companiesByPhone).toHaveBeenCalledWith('380000000001');
    expect(llm.analyzeCall).toHaveBeenCalledWith(
      expect.objectContaining({
        companies: [{ title: 'Тест ТОВ', edrpou: '12345678' }],
      }),
    );
    await expect(db.prisma.ticket.findFirstOrThrow()).resolves.toMatchObject({
      edrpou: '12345678',
      companyTitle: 'Тест ТОВ',
    });
  });

  it('keeps the transcript and does not use an attempt while the gateway is unavailable (D-11, D-62)', async () => {
    companies.companiesByPhone.mockRejectedValue(
      new CompaniesUnavailableError('gateway: unreachable'),
    );
    await insert('one', new Date('2026-01-15T09:00:00Z'));

    await service.tick();
    await service.tick();

    expect(await statusOf('one')).toBe(ProcStatus.TRANSCRIBED);
    await expect(
      db.prisma.call.findUniqueOrThrow({ where: { unitalkCallId: 'one' } }),
    ).resolves.toMatchObject({ attempts: 0, error: 'gateway: unreachable' });
    expect(llm.analyzeCall).not.toHaveBeenCalled();
    await expect(db.prisma.ticket.count()).resolves.toBe(0);
  });

  it('skips a pending call shorter than the threshold, so it does not block the next call of the phone (D-52, D-22)', async () => {
    // Uspacy cannot transcribe the short record: without the skip the call
    // would be postponed for ever and the later call would wait behind it
    transcriber.transcribe.mockImplementation(async (url: string) => {
      if (url.includes('short')) {
        throw new TranscriberUnavailableError('gateway: uspacy unavailable');
      }
      return 'Тестовий текст';
    });
    await insert('short', new Date('2026-01-15T09:00:00Z'), {
      durationSec: 1,
      rawPayload: { call: { link: 'https://api.unitalk.cloud/short' } },
    });
    await insert('long', new Date('2026-01-15T10:00:00Z'), { durationSec: 60 });

    await service.tick();
    expect(await statusOf('short')).toBe(ProcStatus.SKIPPED);

    await service.tick();
    expect(await statusOf('long')).toBe(ProcStatus.TRANSCRIBED);

    await service.tick();
    expect(await statusOf('long')).toBe(ProcStatus.DONE);
    expect(transcriber.transcribe).toHaveBeenCalledTimes(1);
  });

  describe('calls of one phone (D-22, D-20)', () => {
    const ready = async (
      unitalkCallId: string,
      startedAt: Date,
      extra = {},
    ) => {
      const call = await insert(unitalkCallId, startedAt, {
        procStatus: ProcStatus.TRANSCRIBED,
        ...extra,
      });
      await db.prisma.callTranscript.create({
        data: { callId: call.id, text: 'Тестовий текст' },
      });
      return call;
    };

    it('takes the calls of a phone in order and attaches the second to the ticket of the first', async () => {
      // the later call is older in the queue, but earlier by time: it waits
      await ready('later', new Date('2026-01-15T10:00:00Z'));
      await ready('earlier', new Date('2026-01-15T09:00:00Z'), {
        receivedAt: new Date('2026-01-15T11:00:00Z'),
      });

      await service.tick();
      const first = await db.prisma.call.findUniqueOrThrow({
        where: { unitalkCallId: 'earlier' },
      });
      expect(first.procStatus).toBe(ProcStatus.DONE);
      expect(await statusOf('later')).toBe(ProcStatus.TRANSCRIBED);

      llm.analyzeCall.mockImplementation(async (input) => {
        expect(input.candidates.map((candidate) => candidate.id)).toEqual([
          first.ticketId,
        ]);
        return { ...analysis, ticket_id: first.ticketId };
      });
      await service.tick();

      const second = await db.prisma.call.findUniqueOrThrow({
        where: { unitalkCallId: 'later' },
      });
      expect(second.ticketId).toBe(first.ticketId);
      await expect(db.prisma.ticket.count()).resolves.toBe(1);
    });

    it('does not stop the other phones while one call rests', async () => {
      await ready('resting', new Date('2026-01-15T08:00:00Z'), {
        nextAttemptAt: new Date('2999-01-01T00:00:00Z'),
      });
      await ready('blocked', new Date('2026-01-15T09:00:00Z'));
      await ready('other', new Date('2026-01-15T10:00:00Z'), {
        phone: '380000000002',
      });

      await service.tick();

      expect(await statusOf('other')).toBe(ProcStatus.DONE);
      expect(await statusOf('blocked')).toBe(ProcStatus.TRANSCRIBED);
      expect(await statusOf('resting')).toBe(ProcStatus.TRANSCRIBED);
    });

    it('fails a call after the third LLM failure and keeps its transcript (D-19)', async () => {
      const call = await ready('broken', new Date('2026-01-15T09:00:00Z'));
      llm.analyzeCall.mockRejectedValue(new ProcessingError('invalid answer'));

      for (let attempt = 1; attempt <= 3; attempt++) {
        await service.tick();
        // the pause between attempts is not what is tested here
        await db.prisma.call.update({
          where: { id: call.id },
          data: { nextAttemptAt: null },
        });
      }

      expect(await statusOf('broken')).toBe(ProcStatus.FAILED);
      const stored = await db.prisma.call.findUniqueOrThrow({
        where: { id: call.id },
        include: { transcript: true },
      });
      expect(stored.attempts).toBe(3);
      expect(stored.transcript?.text).toBeTruthy();
      expect(llm.analyzeCall).toHaveBeenCalledTimes(3);
    });

    it('lets a later call go when the earlier one has failed', async () => {
      await insert('earlier', new Date('2026-01-15T09:00:00Z'), {
        procStatus: ProcStatus.FAILED,
      });
      await ready('later', new Date('2026-01-15T10:00:00Z'));

      await service.tick();

      expect(await statusOf('later')).toBe(ProcStatus.DONE);
    });
  });
});
