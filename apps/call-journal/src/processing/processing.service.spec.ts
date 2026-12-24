import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { CallsService } from '../calls/calls.service.js';
import type { Env } from '../config/env.validation.js';
import type { Call } from '../generated/prisma/client.js';
import {
  LlmAuthError,
  CompaniesUnavailableError,
  LlmUnavailableError,
  ProcessingError,
  TranscriberUnavailableError,
} from './processing.errors.js';
import type { TicketsService } from '../tickets/tickets.service.js';
import type { CompaniesProvider } from './companies.provider.js';
import { ProcessingService } from './processing.service.js';
import type { CallAnalysis } from './llm.provider.js';

describe('ProcessingService', () => {
  const call = {
    unitalkCallId: '1000000001',
    durationSec: 5,
    rawPayload: { call: { link: 'https://api.unitalk.cloud/demo' } },
  } as unknown as Call;
  const callsService = {
    releaseStale: vi.fn(),
    claimNext: vi.fn(),
    claimTranscribed: vi.fn(),
    finish: vi.fn(),
    complete: vi.fn(),
    skip: vi.fn(),
    postpone: vi.fn(),
    retryLater: vi.fn(),
  };
  const transcriber = { transcribe: vi.fn() };
  const llm = { writeNote: vi.fn(), analyzeCall: vi.fn() };
  const tickets = { findCandidates: vi.fn(), dictionaries: vi.fn() };
  const companies = { companiesByPhone: vi.fn() };
  const companyList = [{ title: 'Тест ТОВ', edrpou: '12345678' }];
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
  const summarizing = {
    ...call,
    procStatus: 'SUMMARIZING',
    phone: '380000000001',
    startedAt: new Date('2026-01-15T10:00:00Z'),
  } as Call;
  const create = (minTranscribeSec = 3) =>
    new ProcessingService(
      callsService as unknown as CallsService,
      {
        get: (key: string) =>
          key === 'PROCESSING_ENABLED'
            ? true
            : key === 'MIN_TRANSCRIBE_SEC'
              ? minTranscribeSec
              : ['4550'],
      } as unknown as ConfigService<Env, true>,
      transcriber,
      llm,
      tickets as unknown as TicketsService,
      companies as CompaniesProvider,
    );

  beforeEach(() => {
    vi.resetAllMocks();
    callsService.releaseStale.mockResolvedValue(0);
    callsService.claimNext.mockResolvedValue(call);
    callsService.claimTranscribed.mockResolvedValue(null);
    llm.analyzeCall.mockResolvedValue(analysis);
    tickets.findCandidates.mockResolvedValue([]);
    companies.companiesByPhone.mockResolvedValue(companyList);
    tickets.dictionaries.mockResolvedValue({ products: [], requestTypes: [] });
    transcriber.transcribe.mockResolvedValue('Тестовий текст');
  });

  it('passes the recording link to the provider and stores the text', async () => {
    await create().tick();

    expect(transcriber.transcribe).toHaveBeenCalledWith(
      'https://api.unitalk.cloud/demo',
    );
    expect(callsService.complete).toHaveBeenCalledWith(call, 'Тестовий текст');
  });

  it('stores an empty transcript: the call is transcribed all the same', async () => {
    transcriber.transcribe.mockResolvedValue('');

    await create().tick();

    expect(callsService.complete).toHaveBeenCalledWith(call, '');
    expect(callsService.retryLater).not.toHaveBeenCalled();
  });

  it.each([
    ['another host', { call: { link: 'https://example.com/demo' } }],
    ['no link', { call: {} }],
  ])('does not call the provider with a link of %s', async (_case, payload) => {
    callsService.claimNext.mockResolvedValue(
      Object.assign({}, call, { rawPayload: payload }),
    );

    await create().tick();

    expect(transcriber.transcribe).not.toHaveBeenCalled();
    expect(callsService.retryLater).toHaveBeenCalledTimes(1);
  });

  it.each([0, 1, 2])(
    'skips a call of %i s: shorter than MIN_TRANSCRIBE_SEC (D-52)',
    async (durationSec) => {
      callsService.claimNext.mockResolvedValue(
        Object.assign({}, call, { durationSec }),
      );

      await create().tick();

      expect(callsService.skip).toHaveBeenCalledWith(
        expect.anything(),
        'no conversation',
      );
      expect(transcriber.transcribe).not.toHaveBeenCalled();
    },
  );

  it.each([3, 4, 600])(
    'transcribes a call of %i s: at or above MIN_TRANSCRIBE_SEC',
    async (durationSec) => {
      callsService.claimNext.mockResolvedValue(
        Object.assign({}, call, { durationSec }),
      );

      await create().tick();

      expect(callsService.skip).not.toHaveBeenCalled();
      expect(transcriber.transcribe).toHaveBeenCalledTimes(1);
    },
  );

  it('still skips a call of 0 s when MIN_TRANSCRIBE_SEC is 0', async () => {
    callsService.claimNext.mockResolvedValue(
      Object.assign({}, call, { durationSec: 0 }),
    );

    await create(0).tick();

    expect(callsService.skip).toHaveBeenCalledTimes(1);
    expect(transcriber.transcribe).not.toHaveBeenCalled();
  });

  it('transcribes a call of 1 s when MIN_TRANSCRIBE_SEC is 0', async () => {
    callsService.claimNext.mockResolvedValue(
      Object.assign({}, call, { durationSec: 1 }),
    );

    await create(0).tick();

    expect(callsService.skip).not.toHaveBeenCalled();
    expect(transcriber.transcribe).toHaveBeenCalledTimes(1);
  });

  it('transcribes a call of unknown duration', async () => {
    callsService.claimNext.mockResolvedValue(
      Object.assign({}, call, { durationSec: null }),
    );

    await create().tick();

    expect(callsService.skip).not.toHaveBeenCalled();
    expect(transcriber.transcribe).toHaveBeenCalledTimes(1);
  });

  it('does not count an attempt while the transcriber is unavailable', async () => {
    transcriber.transcribe.mockRejectedValue(
      new TranscriberUnavailableError('whisper unavailable'),
    );

    await create().tick();

    expect(callsService.postpone).toHaveBeenCalled();
    expect(callsService.retryLater).not.toHaveBeenCalled();
  });

  it.each([
    ['our own error', new ProcessingError('recording is empty')],
    ['a foreign error', new TypeError('may quote personal data')],
  ])('retries later after %s', async (_case, error) => {
    transcriber.transcribe.mockRejectedValue(error);

    await create().tick();

    expect(callsService.retryLater).toHaveBeenCalledWith(
      call,
      error instanceof ProcessingError ? 'recording is empty' : 'TypeError',
    );
  });

  describe('summarizing (TEL-4.2)', () => {
    const claimed = (text: string | null) =>
      callsService.claimTranscribed.mockResolvedValue({
        call: summarizing,
        text,
      });

    it('asks the LLM about the call with its candidates and the reference, then finishes it', async () => {
      claimed('Тестовий текст');
      const candidates = [
        {
          id: 7,
          summary: 'Старе звернення',
          status: 'IN_PROGRESS',
          products: ['Продукт А'],
          requestType: null,
          companyTitle: null,
          calls: [],
        },
      ];
      const dictionaries = {
        products: [{ name: 'Продукт А', description: 'Опис' }],
        requestTypes: ['Тип 1'],
      };
      tickets.findCandidates.mockResolvedValue(candidates);
      tickets.dictionaries.mockResolvedValue(dictionaries);

      await create().tick();

      expect(tickets.findCandidates).toHaveBeenCalledWith(
        '380000000001',
        summarizing.startedAt,
      );
      expect(llm.analyzeCall).toHaveBeenCalledWith({
        transcript: 'Тестовий текст',
        candidates,
        ...dictionaries,
        companies: companyList,
      });
      expect(llm.writeNote).not.toHaveBeenCalled();
      expect(companies.companiesByPhone).toHaveBeenCalledWith('380000000001');
      expect(callsService.finish).toHaveBeenCalledWith(
        summarizing,
        analysis,
        expect.any(Date),
        companyList,
      );
    });

    it('claims with the operators of the queue', async () => {
      await create().tick();

      expect(callsService.claimTranscribed).toHaveBeenCalledWith(['4550']);
    });

    it('keeps has_content = false of the LLM as it is', async () => {
      claimed('Автовідповідач');
      const silent = {
        ...analysis,
        has_content: false,
        call_summary: '',
        is_technical: false,
      };
      llm.analyzeCall.mockResolvedValue(silent);

      await create().tick();

      expect(callsService.finish).toHaveBeenCalledWith(
        summarizing,
        silent,
        expect.any(Date),
        companyList,
      );
    });

    it.each(['', '  \n '])(
      'does not call the LLM for an empty transcript (%j)',
      async (text) => {
        claimed(text);

        await create().tick();

        expect(llm.analyzeCall).not.toHaveBeenCalled();
        expect(tickets.findCandidates).not.toHaveBeenCalled();
        expect(companies.companiesByPhone).not.toHaveBeenCalled();
        expect(callsService.finish).toHaveBeenCalledWith(
          summarizing,
          {
            has_content: false,
            call_summary: '',
            is_technical: false,
            ticket_id: null,
            ticket_summary: '',
            ticket_status: 'IN_PROGRESS',
            products: [],
            request_type: null,
            company_index: null,
          },
          expect.any(Date),
          [],
        );
      },
    );

    it('finishes an empty call without a phone: it has no ticket to look for', async () => {
      callsService.claimTranscribed.mockResolvedValue({
        call: { ...summarizing, phone: null, startedAt: null },
        text: '',
      });

      await create().tick();

      expect(callsService.finish).toHaveBeenCalled();
      expect(callsService.retryLater).not.toHaveBeenCalled();
    });

    it.each([
      ['phone', { phone: null }],
      ['start time', { startedAt: null }],
    ])(
      'retries later a call with content that has no %s, without the LLM',
      async (_c, missing) => {
        callsService.claimTranscribed.mockResolvedValue({
          call: { ...summarizing, ...missing },
          text: 'Тестовий текст',
        });

        await create().tick();

        expect(llm.analyzeCall).not.toHaveBeenCalled();
        expect(companies.companiesByPhone).not.toHaveBeenCalled();
        expect(callsService.finish).not.toHaveBeenCalled();
        expect(callsService.retryLater).toHaveBeenCalledWith(
          expect.anything(),
          'call has no phone or start time',
        );
      },
    );

    it('takes a transcribed call before a pending one', async () => {
      claimed('Тестовий текст');

      await create().tick();

      expect(callsService.claimNext).not.toHaveBeenCalled();
      expect(transcriber.transcribe).not.toHaveBeenCalled();
    });

    it('transcribes a pending call when nothing is transcribed', async () => {
      await create().tick();

      expect(callsService.claimTranscribed).toHaveBeenCalled();
      expect(transcriber.transcribe).toHaveBeenCalled();
      expect(llm.analyzeCall).not.toHaveBeenCalled();
    });

    it.each([
      ['unavailable', new LlmUnavailableError('llm unavailable')],
      ['rejecting the key', new LlmAuthError('llm rejected the key')],
    ])('does not count an attempt while the LLM is %s', async (_c, error) => {
      claimed('Тестовий текст');
      llm.analyzeCall.mockRejectedValue(error);

      await create().tick();

      expect(callsService.postpone).toHaveBeenCalledWith(
        summarizing,
        error.message,
      );
      expect(callsService.retryLater).not.toHaveBeenCalled();
      expect(transcriber.transcribe).not.toHaveBeenCalled();
    });

    it('logs a rejected LLM key as an error, other unavailability as a warning', async () => {
      const error = vi.spyOn(Logger.prototype, 'error').mockImplementation();
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        claimed('Тестовий текст');
        llm.analyzeCall.mockRejectedValue(new LlmUnavailableError('llm: down'));
        await create().tick();
        expect(error).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('llm: down'));

        claimed('Тестовий текст');
        llm.analyzeCall.mockRejectedValue(
          new LlmAuthError('llm: key rejected'),
        );
        await create().tick();
        expect(error).toHaveBeenCalledTimes(1);
        expect(error).toHaveBeenCalledWith(
          expect.stringContaining('llm: key rejected'),
        );
        // the queue still waits (D-11)
        expect(callsService.postpone).toHaveBeenLastCalledWith(
          summarizing,
          'llm: key rejected',
        );
      } finally {
        error.mockRestore();
        warn.mockRestore();
      }
    });

    it('does not count an attempt while the gateway cannot give the companies (D-62)', async () => {
      claimed('Тестовий текст');
      const error = new CompaniesUnavailableError('gateway: unreachable');
      companies.companiesByPhone.mockRejectedValue(error);

      await create().tick();

      expect(callsService.postpone).toHaveBeenCalledWith(
        summarizing,
        error.message,
      );
      expect(callsService.retryLater).not.toHaveBeenCalled();
      expect(llm.analyzeCall).not.toHaveBeenCalled();
      expect(callsService.finish).not.toHaveBeenCalled();
    });

    it('counts an attempt when the gateway fails in another way (D-62)', async () => {
      claimed('Тестовий текст');
      companies.companiesByPhone.mockRejectedValue(
        new ProcessingError('gateway: uspacy answered unexpectedly'),
      );

      await create().tick();

      expect(callsService.retryLater).toHaveBeenCalledWith(
        summarizing,
        'gateway: uspacy answered unexpectedly',
      );
      expect(callsService.postpone).not.toHaveBeenCalled();
      expect(llm.analyzeCall).not.toHaveBeenCalled();
    });

    it('works with no companies at all: the LLM gets an empty list (D-62)', async () => {
      claimed('Тестовий текст');
      companies.companiesByPhone.mockResolvedValue([]);

      await create().tick();

      expect(llm.analyzeCall).toHaveBeenCalledWith(
        expect.objectContaining({ companies: [] }),
      );
      expect(callsService.finish).toHaveBeenCalled();
    });

    it.each([
      [
        'our own error',
        new ProcessingError('invalid answer'),
        'invalid answer',
      ],
      ['a foreign error', new TypeError('may quote the text'), 'TypeError'],
    ])('retries later after %s', async (_c, error, reason) => {
      claimed('Тестовий текст');
      llm.analyzeCall.mockRejectedValue(error);

      await create().tick();

      expect(callsService.retryLater).toHaveBeenCalledWith(summarizing, reason);
      expect(callsService.postpone).not.toHaveBeenCalled();
      expect(transcriber.transcribe).not.toHaveBeenCalled();
    });

    it('retries later when the transcript is missing', async () => {
      claimed(null);

      await create().tick();

      expect(llm.analyzeCall).not.toHaveBeenCalled();
      expect(callsService.finish).not.toHaveBeenCalled();
      expect(callsService.retryLater).toHaveBeenCalledWith(
        summarizing,
        'transcript is missing',
      );
    });
  });

  it('leaves calls queued while processing is switched off', async () => {
    const off = new ProcessingService(
      callsService as unknown as CallsService,
      {
        get: (key: string) => (key === 'PROCESSING_ENABLED' ? false : ['4550']),
      } as unknown as ConfigService<Env, true>,
      transcriber,
      llm,
      tickets as unknown as TicketsService,
      companies as CompaniesProvider,
    );

    await off.tick();

    expect(callsService.releaseStale).not.toHaveBeenCalled();
    expect(callsService.claimNext).not.toHaveBeenCalled();
    expect(transcriber.transcribe).not.toHaveBeenCalled();
  });

  it('does not start a second run while one is in progress', async () => {
    const service = create();

    await Promise.all([service.tick(), service.tick()]);

    expect(callsService.claimNext).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'postpone',
      () =>
        transcriber.transcribe.mockRejectedValue(
          new TranscriberUnavailableError('whisper unavailable'),
        ),
    ],
    [
      'retryLater',
      () =>
        transcriber.transcribe.mockRejectedValue(new ProcessingError('bad')),
    ],
  ])(
    'does not stop the worker when %s itself fails; the call waits for releaseStale',
    async (method, fail) => {
      fail();
      callsService[method as 'postpone' | 'retryLater'].mockRejectedValue(
        new Error('database is locked: 380000000001'),
      );
      const error = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const service = create();

      await expect(service.tick()).resolves.toBeUndefined();
      // the flag is released: the next run goes on
      await service.tick();

      expect(callsService.claimNext).toHaveBeenCalledTimes(2);
      // the log has the error class, not the text with the phone
      const logged = error.mock.calls.map((args) => String(args[0])).join('\n');
      expect(logged).toContain('worker failed');
      expect(logged).not.toContain('380000000001');
    },
  );

  it('keeps working after a failed run', async () => {
    const service = create();
    callsService.claimNext.mockRejectedValueOnce(new Error('db'));

    await expect(service.tick()).resolves.toBeUndefined();
    await service.tick();

    expect(callsService.claimNext).toHaveBeenCalledTimes(2);
  });
});
