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
  /** How many times each call is analyzed (1-5, default 1). */
  runs?: number;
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
// null in `calls.has_content` means the call is not processed yet
const showHasContent = (value: boolean | null): string =>
  value === null ? 'not processed' : String(value);
const showProducts = (products: string[]): string =>
  `[${[...products].sort().join(', ')}]`;

const describe = (result: Result): string =>
  `has_content=${showHasContent(result.hasContent)}, status=${show(result.status)}, type=${show(result.type)}, products=${showProducts(result.products)}`;

// The ticket fields are not compared when the ticket is shared with other calls
// (its status, type and products belong to the whole ticket) or when the new
// answer has no content (it gives no ticket, D-23).
const changedFields = (
  stored: Result,
  fresh: Result,
  shared: boolean,
): Field[] => {
  const same: Record<Field, boolean> = {
    // null: not processed yet, nothing to compare
    has_content:
      stored.hasContent === null || stored.hasContent === fresh.hasContent,
    status: stored.status === fresh.status,
    type: stored.type === fresh.type,
    // the order of the products means nothing
    products: showProducts(stored.products) === showProducts(fresh.products),
  };
  const compareTicket = !shared && fresh.hasContent === true;
  return FIELDS.filter(
    (field) => !same[field] && (field === 'has_content' || compareTicket),
  );
};

interface Run {
  analysis: CallAnalysis;
  fresh: Result;
  ms: number;
}

// what the runs of one call are compared by: the fields above and is_technical
const RUN_FIELDS = [...FIELDS, 'is_technical'] as const;
type RunField = (typeof RUN_FIELDS)[number];

const valueOf = (run: Run, field: RunField): string =>
  field === 'is_technical'
    ? String(run.analysis.is_technical)
    : field === 'products'
      ? showProducts(run.fresh.products)
      : show(
          field === 'has_content'
            ? run.fresh.hasContent
            : field === 'status'
              ? run.fresh.status
              : run.fresh.type,
        );

// the fields in which the runs of one call gave different answers
const differingFields = (runs: Run[]): RunField[] =>
  RUN_FIELDS.filter(
    (field) => new Set(runs.map((r) => valueOf(r, field))).size > 1,
  );

const variants = (runs: Run[], field: RunField): string =>
  [...new Set(runs.map((r) => valueOf(r, field)))].sort().join('|');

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
  const runCount = options.runs ?? 1;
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
                id: true,
                _count: { select: { calls: true } },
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
  let unstable = 0;
  let notCompared = 0;
  let totalMs = 0;
  const statuses = new Map<string, number>();
  const types = new Map<string, number>();
  const changes = new Map<Field, number>();

  write(
    `model: ${options.model}; calls: ${rows.length}${runCount > 1 ? `; runs per call: ${runCount}` : ''}`,
  );
  if (options.ids) {
    const found = new Set(rows.map((row) => row.callId));
    const missing = [...new Set(options.ids)]
      .filter((id) => !found.has(id))
      .sort((a, b) => a - b);
    if (missing.length > 0) {
      write(`no transcript for ids: ${missing.join(', ')}`);
    }
  }
  write(
    'no candidate tickets are given: matching with an existing ticket (open or closed) is not checked',
  );
  if (options.text) {
    write('WARNING: the output holds texts of the calls: do not share it');
  }
  for (const row of rows) {
    write('');
    const ticket = row.call.ticket;
    write(`=== call ${row.callId}${ticket ? ` ticket ${ticket.id}` : ''} ===`);
    const stored: Result = {
      hasContent: row.call.hasContent,
      status: ticket?.status ?? null,
      type: ticket?.requestType?.name ?? null,
      products: ticket?.products.map((item) => item.product.name) ?? [],
    };
    // the status, type and products of the ticket belong to all its calls
    const calls = ticket?._count.calls ?? 0;
    const shared = calls > 1;
    write(
      ticket
        ? `stored: ${describe(stored)}${shared ? `; shared ticket (${calls} calls): status, type, products not compared` : ''}`
        : `stored: no ticket, has_content=${showHasContent(stored.hasContent)}`,
    );
    if (row.text.trim() === '') {
      // D-23: an empty transcript is decided without the LLM
      skipped += 1;
      write('skipped: empty transcript (no LLM request)');
      continue;
    }
    // the runs go one after another; a failed run counts as an error and
    // does not stop the rest
    const runs: Run[] = [];
    for (let run = 0; run < runCount; run++) {
      const started = performance.now();
      let analysis: CallAnalysis;
      try {
        analysis = await options.provider.analyzeCall({
          transcript: row.text,
          candidates: [],
          companies: [],
          ...dictionaries,
        });
      } catch (error) {
        errors += 1;
        write(
          `${runCount > 1 ? `run ${run + 1}/${runCount} ` : ''}error: ${describeError(error)} (${Math.round(performance.now() - started)} ms)`,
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
      runs.push({ analysis, fresh, ms });
    }
    // with several runs: the verdict needs at least two successful ones
    const runsLabel =
      runs.length === runCount
        ? `runs: ${runCount}`
        : `runs: ${runs.length} of ${runCount} ok`;
    // everything below is about the first successful run
    const first = runs[0];
    if (!first) {
      if (runCount > 1) write(`${runsLabel}, not enough to compare`);
      continue;
    }
    const { analysis, fresh, ms } = first;
    write(
      `new:    ${describe(fresh)}, is_technical=${analysis.is_technical} (${ms} ms)`,
    );
    if (runCount > 1) {
      if (runs.length < 2) {
        write(`${runsLabel}, not enough to compare`);
      } else {
        const differs = differingFields(runs);
        if (differs.length === 0) {
          write(`${runsLabel}, stable`);
        } else {
          unstable += 1;
          write(`${runsLabel}, differs: ${differs.join(', ')}`);
          write(
            `variants: ${differs
              .map((field) => `${field}: ${variants(runs, field)}`)
              .join('; ')}`,
          );
        }
      }
    }
    if (shared) notCompared += 1;
    const changed = changedFields(stored, fresh, shared);
    if (changed.length > 0) write(`changed: ${changed.join(', ')}`);
    for (const field of changed) {
      changes.set(field, (changes.get(field) ?? 0) + 1);
    }
    if (fresh.hasContent) {
      bump(statuses, show(fresh.status));
      bump(types, fresh.type ?? '(none)');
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
    `calls: ${rows.length}, ${runCount > 1 ? 'runs ' : ''}ok ${ok}, errors ${errors}, skipped ${skipped}`,
  );
  write(`new statuses: ${histogram(statuses)}`);
  write(`new types: ${histogram(types)}`);
  write(
    `changed: ${FIELDS.map((field) => `${field} ${changes.get(field) ?? 0}`).join(', ')}`,
  );
  write(`not compared (shared ticket): ${notCompared} calls`);
  if (runCount > 1) write(`unstable calls: ${unstable}`);
  write(`mean time: ${ok ? `${Math.round(totalMs / ok)} ms` : '-'}`);
}

export const MAX_RUNS = 5;

// --runs: digits only, 1..MAX_RUNS (every run is a paid request)
export function parseRuns(text: string): number {
  const value = /^\d+$/.test(text.trim()) ? Number(text) : NaN;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_RUNS) {
    throw new Error(`--runs: expected an integer 1-${MAX_RUNS}, got "${text}"`);
  }
  return value;
}
