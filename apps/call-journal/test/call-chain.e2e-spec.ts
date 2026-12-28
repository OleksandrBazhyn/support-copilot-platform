import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
import { ProcStatus } from './../src/generated/prisma/client.js';
import { PrismaService } from './../src/prisma/prisma.service.js';
import { COMPANIES_PROVIDER } from './../src/processing/companies.provider.js';
import {
  LLM_PROVIDER,
  type CallAnalysis,
  type CallAnalysisInput,
} from './../src/processing/llm.provider.js';
import { ProcessingService } from './../src/processing/processing.service.js';
import { TRANSCRIPTION_PROVIDER } from './../src/processing/transcription.provider.js';
import {
  createTestDatabase,
  type TestDatabase,
} from './support/test-database.js';

const KEY = process.env.N8N_API_KEY as string;
const PHONE = '380000000001';

// anonymized fixtures only; the link host must be the allowed one (D-5)
const callEnd = (id: number, date: string) => ({
  event: 'CALL_END',
  projectName: 'demo',
  call: {
    id,
    from: PHONE,
    to: ['4550'],
    direction: 'IN',
    date,
    secondsTalk: 60,
    link: `https://api.unitalk.cloud/recordings/${id}`,
  },
});

const TEXTS: Record<string, string> = {
  '1000000001': 'First call: the client asks about the report.',
  '1000000002': 'Second call: the client asks about the same report.',
  '1000000003': 'Third call: silence, nothing was said.',
};

const analysis = (extra: Partial<CallAnalysis>): CallAnalysis => ({
  has_content: true,
  call_summary: 'Fixture call summary',
  is_technical: true,
  ticket_id: null,
  ticket_summary: 'Fixture ticket summary',
  ticket_status: 'IN_PROGRESS',
  products: [],
  request_type: null,
  company_index: null,
  ...extra,
});

describe('Call chain (e2e)', () => {
  let app: INestApplication<App>;
  let db: TestDatabase;
  let processing: ProcessingService;
  const seenInputs: CallAnalysisInput[] = [];

  // fakes instead of Uspacy, OpenAI and the gateway: nothing leaves the process
  const transcriber = {
    transcribe: (url: string) =>
      Promise.resolve(TEXTS[url.split('/').pop() as string] as string),
  };
  const llm = {
    writeNote: () => Promise.reject(new Error('not used')),
    analyzeCall: (input: CallAnalysisInput) => {
      seenInputs.push(input);
      if (input.transcript.startsWith('Third')) {
        return Promise.resolve(analysis({ has_content: false }));
      }
      // the id is taken from the candidates the worker gave, not guessed
      const [candidate] = input.candidates;
      return Promise.resolve(
        analysis({ ticket_id: candidate ? candidate.id : null }),
      );
    },
  };
  const companies = { companiesByPhone: () => Promise.resolve([]) };

  beforeEach(async () => {
    seenInputs.length = 0;
    db = await createTestDatabase();
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(db.prisma)
      .overrideProvider(TRANSCRIPTION_PROVIDER)
      .useValue(transcriber)
      .overrideProvider(LLM_PROVIDER)
      .useValue(llm)
      .overrideProvider(COMPANIES_PROVIDER)
      .useValue(companies)
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    processing = app.get(ProcessingService);
  });

  afterEach(async () => {
    await app.close();
    await db.cleanup();
  });

  const webhook = (body: object) =>
    request(app.getHttpServer())
      .post(`/webhook/unitalk/${process.env.WEBHOOK_TOKEN}`)
      .send(body)
      .expect(200);

  const callOf = (unitalkCallId: string) =>
    db.prisma.call.findUniqueOrThrow({ where: { unitalkCallId } });

  it('turns two calls about one question into one ticket and ignores a call without content', async () => {
    await webhook(callEnd(1000000001, '2026-01-15 10:00:00'));
    await webhook(callEnd(1000000002, '2026-01-15 11:00:00'));
    await webhook(callEnd(1000000003, '2026-01-15 12:00:00'));

    // first call: one tick transcribes it, the next one runs the LLM; the
    // calls of one number go in order (D-22)
    await processing.tick();
    expect((await callOf('1000000001')).procStatus).toBe(
      ProcStatus.TRANSCRIBED,
    );
    expect((await callOf('1000000002')).procStatus).toBe(ProcStatus.PENDING);
    await processing.tick();
    expect((await callOf('1000000001')).procStatus).toBe(ProcStatus.DONE);

    // the rest of the queue: two calls, two ticks each
    for (let i = 0; i < 4; i++) await processing.tick();

    for (const id of Object.keys(TEXTS)) {
      expect((await callOf(id)).procStatus).toBe(ProcStatus.DONE);
    }

    // the second call saw the ticket of the first one as its only candidate
    expect(seenInputs).toHaveLength(3);
    expect(seenInputs[0]?.candidates).toEqual([]);
    expect(seenInputs[1]?.candidates).toHaveLength(1);

    const response = await request(app.getHttpServer())
      .get('/api/tickets')
      .set('X-API-Key', KEY)
      .expect(200);

    expect(response.body).toHaveLength(1);
    expect(response.body[0]).toMatchObject({
      contact: PHONE,
      summary: 'Fixture ticket summary',
      status: 'IN_PROGRESS',
      callsCount: 2,
    });

    const first = await callOf('1000000001');
    const second = await callOf('1000000002');
    const third = await callOf('1000000003');
    expect(first.ticketId).toBe(response.body[0].id);
    expect(second.ticketId).toBe(response.body[0].id);
    // a call without content creates no ticket and belongs to none (D-23)
    expect(third.ticketId).toBeNull();
    // the transcript is kept for every call
    await expect(
      db.prisma.callTranscript.findUniqueOrThrow({
        where: { callId: third.id },
      }),
    ).resolves.toMatchObject({ text: TEXTS['1000000003'] });

    // D-86: the whole way of a call is in its events, in order, from the
    // webhook to done; a call without content says so
    const trail = async (id: number) =>
      (
        await db.prisma.callEvent.findMany({
          where: { callId: id },
          orderBy: { id: 'asc' },
        })
      ).map((event) => `${event.fromStatus}>${event.toStatus}`);
    expect(await trail(first.id)).toEqual([
      'null>PENDING',
      'PENDING>TRANSCRIBING',
      'TRANSCRIBING>TRANSCRIBED',
      'TRANSCRIBED>SUMMARIZING',
      'SUMMARIZING>DONE',
    ]);
    const last = await db.prisma.callEvent.findFirstOrThrow({
      where: { callId: third.id },
      orderBy: { id: 'desc' },
    });
    expect(last).toMatchObject({
      toStatus: ProcStatus.DONE,
      detail: 'no content',
    });
  });
});
