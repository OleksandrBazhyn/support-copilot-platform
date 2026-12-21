import type { PrismaClient } from '../generated/prisma/client.js';
import type { CallAnalysis, LlmProvider } from '../processing/llm.provider.js';
import { describeError } from './compare-models.js';

export interface AnalyzeOptions {
  prisma: Pick<PrismaClient, 'callTranscript' | 'product' | 'requestType'>;
  model: string;
  /** How many calls to take; ignored when `ids` is given. */
  limit: number;
  /** Take exactly these calls (internal ids) instead of the first `limit`. */
  ids?: number[];
  provider: LlmProvider;
  /** Also print the transcript and the new summaries (they are texts). */
  text: boolean;
  write: (line: string) => void;
}

// what is compared: the fields the prompt decides
interface Result {
  hasContent: boolean | null;
  status: string | null;
  type: string | null;
  products: string[];
}

const FIELDS = ['has_content', 'status', 'type', 'products'] as const;
type Field = (typeof FIELDS)[number];

const show = (value: string | boolean | null): string =>
  value === null ? 'none' : String(value);
const showProducts = (products: string[]): string =>
  `[${[...products].sort().join(', ')}]`;

const describe = (result: Result): string =>
  `has_content=${show(result.hasContent)}, status=${show(result.status)}, type=${show(result.type)}, products=${showProducts(result.products)}`;

const changedFields = (stored: Result, fresh: Result): Field[] => {
  const same: Record<Field, boolean> = {
    has_content: stored.hasContent === fresh.hasContent,
    status: stored.status === fresh.status,
    type: stored.type === fresh.type,
    // the order of the products means nothing
    products: showProducts(stored.products) === showProducts(fresh.products),
  };
  return FIELDS.filter((field) => !same[field]);
};

const bump = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

const histogram = (counts: Map<string, number>): string =>
  counts.size === 0
    ? '-'
    : [...counts]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, count]) => `${key}: ${count}`)
        .join(', ');

// Runs the stored transcripts through the current prompt one after another and
// compares the answer with what is stored. Nothing is written. By default only
// the internal call id and values from the reference lists are printed: no
// phone, link, summary or transcript is even read (they are with `text`).
export async function analyzeCalls(options: AnalyzeOptions): Promise<void> {
  const { prisma, write } = options;
  const [rows, products, requestTypes] = await Promise.all([
    prisma.callTranscript.findMany({
      where: options.ids ? { callId: { in: options.ids } } : undefined,
      orderBy: { callId: 'asc' },
      take: options.ids ? undefined : options.limit,
      select: {
        callId: true,
        text: true,
        call: {
          select: {
            hasContent: true,
            ticket: {
              select: {
                status: true,
                requestType: { select: { name: true } },
                products: { select: { product: { select: { name: true } } } },
              },
            },
          },
        },
      },
    }),
    prisma.product.findMany({ orderBy: { id: 'asc' } }),
    prisma.requestType.findMany({ orderBy: { id: 'asc' } }),
  ]);
  const dictionaries = {
    products: products.map(({ name, description }) => ({ name, description })),
    requestTypes: requestTypes.map(({ name }) => name),
  };

  let ok = 0;
  let errors = 0;
  let skipped = 0;
  let totalMs = 0;
  const statuses = new Map<string, number>();
  const types = new Map<string, number>();
  const changes = new Map<Field, number>();

  write(`model: ${options.model}; calls: ${rows.length}`);
  write(
    'no candidate tickets are given: matching with an existing ticket is not checked',
  );
  if (options.text) {
    write('WARNING: the output holds texts of the calls: do not share it');
  }
  for (const row of rows) {
    write('');
    write(`=== call ${row.callId} ===`);
    const ticket = row.call.ticket;
    const stored: Result = {
      hasContent: row.call.hasContent,
      status: ticket?.status ?? null,
      type: ticket?.requestType?.name ?? null,
      products: ticket?.products.map((item) => item.product.name) ?? [],
    };
    write(
      ticket
        ? `stored: ${describe(stored)}`
        : `stored: no ticket, has_content=${show(stored.hasContent)}`,
    );
    if (row.text.trim() === '') {
      // D-23: an empty transcript is decided without the LLM
      skipped += 1;
      write('skipped: empty transcript (no LLM request)');
      continue;
    }
    const started = performance.now();
    let analysis: CallAnalysis;
    try {
      analysis = await options.provider.analyzeCall({
        transcript: row.text,
        candidates: [],
        ...dictionaries,
      });
    } catch (error) {
      errors += 1;
      write(
        `error: ${describeError(error)} (${Math.round(performance.now() - started)} ms)`,
      );
      continue;
    }
    const ms = Math.round(performance.now() - started);
    ok += 1;
    totalMs += ms;
    // a call without content gives no ticket (D-23)
    const fresh: Result = analysis.has_content
      ? {
          hasContent: true,
          status: analysis.ticket_status,
          type: analysis.request_type,
          products: analysis.products,
        }
      : { hasContent: false, status: null, type: null, products: [] };
    write(
      `new:    ${describe(fresh)}, is_technical=${analysis.is_technical} (${ms} ms)`,
    );
    const changed = changedFields(stored, fresh);
    if (changed.length > 0) write(`changed: ${changed.join(', ')}`);
    for (const field of changed) {
      changes.set(field, (changes.get(field) ?? 0) + 1);
    }
    if (fresh.hasContent) {
      bump(statuses, show(fresh.status));
      bump(types, show(fresh.type));
    }
    if (options.text) {
      write(`transcript: ${row.text}`);
      write(`call_summary: ${analysis.call_summary}`);
      write(`ticket_summary: ${analysis.ticket_summary}`);
    }
  }

  write('');
  write('=== summary ===');
  write(
    `calls: ${rows.length}, ok ${ok}, errors ${errors}, skipped ${skipped}`,
  );
  write(`new statuses: ${histogram(statuses)}`);
  write(`new types: ${histogram(types)}`);
  write(
    `changed: ${FIELDS.map((field) => `${field} ${changes.get(field) ?? 0}`).join(', ')}`,
  );
  write(`mean time: ${ok ? `${Math.round(totalMs / ok)} ms` : '-'}`);
}
