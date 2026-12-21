import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';
import { PrismaClient } from '../generated/prisma/client.js';
import type { LlmProvider } from '../processing/llm.provider.js';
import { ProcessingError } from '../processing/processing.errors.js';

export interface CompareOptions {
  prisma: Pick<PrismaClient, 'callTranscript'>;
  models: string[];
  /** How many calls to take; ignored when `ids` is given. */
  limit: number;
  /** Take exactly these calls (internal ids) instead of the first `limit`. */
  ids?: number[];
  /** One provider per model; the transcript goes to it as is. */
  createProvider: (model: string) => LlmProvider;
  /** Everything goes here and nowhere else: the output holds transcripts. */
  write: (line: string) => void;
}

interface Tally {
  ok: number;
  errors: number;
  totalMs: number;
}

// The messages of our own errors are safe (they hold no key, text or address,
// see the adapter); the message of any other error is not known to be.
export const describeError = (error: unknown): string =>
  error instanceof ProcessingError
    ? `${error.constructor.name}: ${error.message}`
    : error instanceof Error
      ? error.constructor.name
      : 'unknown error';

/**
 * A connection that cannot write: SQLite refuses every change on it. The
 * option goes through the Prisma adapter to better-sqlite3.
 */
export const openReadonlyPrisma = (dbPath: string): PrismaClient =>
  new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: `file:${dbPath}`, readonly: true }),
  });

// Runs the stored transcripts through each model one after another (no burst
// into the rate limits) and prints the answers. Only the internal call id is
// printed: no phone, recording link or raw payload is even read.
export async function compareModels(options: CompareOptions): Promise<void> {
  const { prisma, models, write } = options;
  const rows = await prisma.callTranscript.findMany({
    where: options.ids ? { callId: { in: options.ids } } : undefined,
    orderBy: { callId: 'asc' },
    take: options.ids ? undefined : options.limit,
    select: { callId: true, text: true },
  });
  const providers = new Map(
    models.map((model) => [model, options.createProvider(model)]),
  );
  const tally = new Map<string, Tally>(
    models.map((model) => [model, { ok: 0, errors: 0, totalMs: 0 }]),
  );

  write(`models: ${models.join(', ')}; calls: ${rows.length}`);
  for (const row of rows) {
    write('');
    write(`=== call ${row.callId} ===`);
    write(row.text);
    if (row.text.trim() === '') {
      // D-23: an empty transcript is decided without the LLM
      write('skipped: empty transcript (no LLM request)');
      continue;
    }
    for (const model of models) {
      const stats = tally.get(model)!;
      const started = performance.now();
      try {
        const note = await providers.get(model)!.writeNote(row.text);
        const ms = Math.round(performance.now() - started);
        stats.ok += 1;
        stats.totalMs += ms;
        write(`--- ${model} (${ms} ms)`);
        write(`has_content: ${note.has_content}`);
        write(`is_technical: ${note.is_technical}`);
        write(`call_summary: ${note.call_summary}`);
      } catch (error) {
        const ms = Math.round(performance.now() - started);
        stats.errors += 1;
        write(`--- ${model} (${ms} ms)`);
        write(`error: ${describeError(error)}`);
      }
    }
  }

  write('');
  write('=== summary (mean time over the successful answers) ===');
  for (const model of models) {
    const { ok, errors, totalMs } = tally.get(model)!;
    const mean = ok ? `, mean ${Math.round(totalMs / ok)} ms` : '';
    write(`${model}: ok ${ok}, errors ${errors}${mean}`);
  }
}
