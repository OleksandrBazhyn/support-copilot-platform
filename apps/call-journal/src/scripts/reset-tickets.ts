import Database from 'better-sqlite3';
import type { PrismaClient } from '../generated/prisma/client.js';
import { backupDatabase } from '../backup/backup-db.js';

// TEL-5.6, the final run: the tickets are deleted and the processed calls go
// back to the LLM step (the same effect as the SQL of D-24), so that every
// ticket is built again from the stored transcripts.

/** The app is working on calls: its queue would overwrite the reset. */
export class ResetRefusedError extends Error {}

export interface ResetOptions {
  /** Read-only connection: the report is built with it (never writes). */
  prisma: Pick<PrismaClient, 'ticket' | 'ticketProduct' | 'call'>;
  dbPath: string;
  /** false: only the report (dry run). */
  apply: boolean;
  /** 12 digits: reset only this number (tickets and calls); omitted: all. */
  phone?: string;
  /** How many copies of the `pre-reset` kind to keep. */
  keep: number;
  write: (line: string) => void;
  /** The copy before the changes (D-29); replaceable in tests. */
  backup?: typeof backupDatabase;
}

interface Counts {
  tickets: number;
  ticketsByStatus: [string, number][];
  ticketProducts: number;
  callsByStatus: [string, number][];
  /** `done` calls with a transcript: they go back to `transcribed`. */
  toRequeue: number;
  /** `done` calls without a transcript: no way to analyze them again. */
  doneWithoutTranscript: number;
  /** `summarizing` and `transcribing`: the app is working on them. */
  busy: number;
}

const BUSY = ['SUMMARIZING', 'TRANSCRIBING'] as const;
const PHONE_RE = /^\d{12}$/;

async function count(
  prisma: ResetOptions['prisma'],
  phone?: string,
): Promise<Counts> {
  const ticketWhere = phone ? { contact: phone } : {};
  const callWhere = phone ? { phone } : {};
  const [tickets, ticketsByStatus, ticketProducts, callsByStatus] =
    await Promise.all([
      prisma.ticket.count({ where: ticketWhere }),
      prisma.ticket.groupBy({
        by: ['status'],
        where: ticketWhere,
        _count: { _all: true },
      }),
      prisma.ticketProduct.count({
        where: phone ? { ticket: { contact: phone } } : {},
      }),
      prisma.call.groupBy({
        by: ['procStatus'],
        where: callWhere,
        _count: { _all: true },
      }),
    ]);
  const [toRequeue, doneWithoutTranscript, busy] = await Promise.all([
    prisma.call.count({
      where: { ...callWhere, procStatus: 'DONE', transcript: { isNot: null } },
    }),
    prisma.call.count({
      where: { ...callWhere, procStatus: 'DONE', transcript: { is: null } },
    }),
    prisma.call.count({
      where: { ...callWhere, procStatus: { in: [...BUSY] } },
    }),
  ]);
  const byKey = (rows: [string, number][]) =>
    rows.sort(([a], [b]) => a.localeCompare(b));
  return {
    tickets,
    ticketsByStatus: byKey(
      ticketsByStatus.map((r) => [r.status, r._count._all]),
    ),
    ticketProducts,
    callsByStatus: byKey(
      callsByStatus.map((r) => [r.procStatus, r._count._all]),
    ),
    toRequeue,
    doneWithoutTranscript,
    busy,
  };
}

// Same SQL as in D-24 plus the ticket link; only `done` calls that have a
// transcript. Tickets go first: `ticket_products` cascade, `calls.ticket_id`
// is set to NULL by the foreign key, and is cleared explicitly anyway.
// With `phone` every statement is limited to that number.
function applyReset(
  dbPath: string,
  phone?: string,
): { tickets: number; calls: number } {
  const args = phone ? [phone] : [];
  const callOf = phone ? ' AND phone = ?' : '';
  const ticketsOf = phone ? ' WHERE contact = ?' : '';
  const db = new Database(dbPath, { fileMustExist: true });
  try {
    return db.transaction(() => {
      // checked again inside the transaction: the first check was earlier
      const busy = db
        .prepare(
          `SELECT COUNT(*) AS n FROM calls WHERE proc_status IN ('summarizing', 'transcribing')${callOf}`,
        )
        .get(...args) as { n: number };
      if (busy.n) {
        throw new ResetRefusedError(
          `${busy.n} calls are being processed, nothing changed`,
        );
      }
      // calls first: the ones of this number or linked to its tickets
      if (phone) {
        db.prepare(
          `UPDATE calls SET ticket_id = NULL
           WHERE phone = ? OR ticket_id IN (SELECT id FROM tickets WHERE contact = ?)`,
        ).run(phone, phone);
        db.prepare(
          `DELETE FROM ticket_products
           WHERE ticket_id IN (SELECT id FROM tickets WHERE contact = ?)`,
        ).run(phone);
      } else {
        db.prepare('UPDATE calls SET ticket_id = NULL').run();
        db.prepare('DELETE FROM ticket_products').run();
      }
      const tickets = db
        .prepare(`DELETE FROM tickets${ticketsOf}`)
        .run(...args).changes;
      const calls = db
        .prepare(
          `UPDATE calls
           SET proc_status = 'transcribed',
               call_summary = NULL,
               is_technical = NULL,
               has_content = NULL,
               processed_at = NULL,
               attempts = 0,
               error = NULL,
               next_attempt_at = NULL,
               processing_started_at = NULL,
               ticket_id = NULL
           WHERE proc_status = 'done'
             AND id IN (SELECT call_id FROM call_transcripts)${callOf}`,
        )
        .run(...args).changes;
      return { tickets, calls };
    })();
  } finally {
    db.close();
  }
}

/**
 * Prints what a reset would do; with `apply` makes a copy of the database,
 * then does it in one transaction. Prints only numbers: no text, phone or link.
 */
export async function resetTickets(options: ResetOptions): Promise<void> {
  const { write, phone } = options;
  if (phone !== undefined && !PHONE_RE.test(phone)) {
    throw new ResetRefusedError('phone must be 12 digits, nothing changed');
  }
  const c = await count(options.prisma, phone);

  // the number itself is never printed
  if (phone) write('phone: filtered');
  const row = (label: string, value: number) => write(`${label}: ${value}`);
  const parts = (rows: [string, number][]) =>
    rows.length ? rows.map(([k, n]) => `${k}=${n}`).join(', ') : 'none';
  row('tickets', c.tickets);
  write(`tickets by status: ${parts(c.ticketsByStatus)}`);
  row('ticket_products', c.ticketProducts);
  write(`calls by proc_status: ${parts(c.callsByStatus)}`);
  row('calls to return to transcribed', c.toRequeue);
  row('done calls skipped (no transcript)', c.doneWithoutTranscript);

  if (!options.apply) {
    write('dry run: nothing changed. Add --apply to do it.');
    return;
  }

  if (c.busy) {
    throw new ResetRefusedError(
      `${c.busy} calls are in summarizing/transcribing: the app is processing the queue. ` +
        'Stop call-journal first: npm run compose -- stop call-journal',
    );
  }

  const backup = options.backup ?? backupDatabase;
  const file = await backup(options.dbPath, 'pre-reset', options.keep);
  if (!file) throw new Error('no database to copy, nothing changed');
  write(`backup saved: ${file}`);

  const done = applyReset(options.dbPath, phone);
  write(`deleted tickets: ${done.tickets}`);
  write(`calls returned to transcribed: ${done.calls}`);
  write('start the app: npm run compose -- up -d call-journal');
}
