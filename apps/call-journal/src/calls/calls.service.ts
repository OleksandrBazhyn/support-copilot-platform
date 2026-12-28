import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { type Call, Prisma, ProcStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type {
  CallAnalysis,
  CompanyOption,
} from '../processing/llm.provider.js';
import { ProcessingError } from '../processing/processing.errors.js';
import { TicketsService } from '../tickets/tickets.service.js';

export type NewCall = Pick<
  Prisma.CallCreateInput,
  | 'unitalkCallId'
  | 'startedAt'
  | 'phone'
  | 'direction'
  | 'operator'
  | 'durationSec'
  | 'rawPayload'
  | 'procStatus'
  | 'error'
>;

export const STALE_AFTER_MS = 10 * 60 * 1000;
const RETRY_STEP_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const UNAVAILABLE_PAUSE_MS = 60 * 1000;

// where a call goes back to when its step fails, is interrupted or postponed
const STEP_START: Partial<Record<ProcStatus, ProcStatus>> = {
  [ProcStatus.TRANSCRIBING]: ProcStatus.PENDING,
  [ProcStatus.SUMMARIZING]: ProcStatus.TRANSCRIBED,
};

// the Prisma error code or the class name; neither holds personal data
const errorCode = (error: unknown): string => {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code;
  return error instanceof Error ? error.constructor.name : 'unknown';
};

@Injectable()
export class CallsService {
  private readonly logger = new Logger(CallsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tickets: TicketsService,
  ) {}

  // The unique index, not a prior SELECT, rejects duplicates (FR-2):
  // two simultaneous webhooks cannot both pass it.
  async createIfNew(call: NewCall): Promise<boolean> {
    try {
      // D-86: the receipt is the first event of the call, in the same write
      await this.prisma.call.create({
        data: {
          ...call,
          events: {
            create: {
              fromStatus: null,
              toStatus: call.procStatus ?? ProcStatus.PENDING,
              attempt: 0,
              detail: typeof call.error === 'string' ? call.error : null,
            },
          },
        },
      });
      return true;
    } catch (error) {
      const code = errorCode(error);
      if (code === 'P2002') return false;

      // never rethrow as is: the query parameters hold the phone and the
      // recording link, and Nest would print them
      this.logger.error(`call ${call.unitalkCallId}: not saved (${code})`);
      throw new InternalServerErrorException();
    }
  }

  // takes the oldest due call, pending → transcribing; null when the queue
  // is empty (FR-5)
  async claimNext(operators: string[], now = new Date()): Promise<Call | null> {
    // only our operators' calls are processed (invariant 5)
    const pending = {
      procStatus: ProcStatus.PENDING,
      operator: { in: operators },
    };
    const call = await this.prisma.call.findFirst({
      where: {
        ...pending,
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
    });
    if (!call) return null;

    const claim = {
      procStatus: ProcStatus.TRANSCRIBING,
      processingStartedAt: now,
    };
    // conditional on `pending`: whoever claimed it between the two queries wins
    const won = await this.claim(call, { id: call.id, ...pending }, claim);
    return won ? { ...call, ...claim } : null;
  }

  // Takes the oldest due transcribed call that no earlier call of the same
  // phone is still ahead of, transcribed → summarizing, with its transcript;
  // null when there is none (D-22). A blocked call is skipped, not waited for:
  // one client's queue must not stop the others. The blockers are the calls of
  // `operators` only (invariant 5): the queue never takes the rest, so they
  // would block forever. `text` is null only if the row is missing, which
  // `complete` makes impossible: the caller treats it as a failed attempt.
  async claimTranscribed(
    operators: string[],
    now = new Date(),
  ): Promise<{ call: Call; text: string | null } | null> {
    const waiting = { procStatus: ProcStatus.TRANSCRIBED };
    const blockers = operators.length
      ? Prisma.join(operators)
      : Prisma.sql`NULL`;
    // Prisma cannot say "no other row of this table with ..." in a `where`
    const [first] = await this.prisma.$queryRaw<Array<{ id: number }>>`
      SELECT c.id FROM calls c
      WHERE c.proc_status = 'transcribed'
        AND (c.next_attempt_at IS NULL OR c.next_attempt_at <= ${now})
        AND NOT EXISTS (
          SELECT 1 FROM calls b
          WHERE b.phone = c.phone
            AND b.operator IN (${blockers})
            AND b.proc_status IN ('pending', 'transcribing', 'transcribed', 'summarizing')
            AND (b.started_at < c.started_at
              OR (b.started_at = c.started_at AND b.id < c.id))
        )
      ORDER BY c.received_at ASC, c.id ASC
      LIMIT 1`;
    if (!first) return null;

    const found = await this.prisma.call.findUnique({
      where: { id: first.id },
      include: { transcript: true },
    });
    if (!found) return null;

    const { transcript, ...call } = found;
    const claim = {
      procStatus: ProcStatus.SUMMARIZING,
      processingStartedAt: now,
    };
    // conditional on `transcribed`: whoever claimed it between the two queries wins
    const won = await this.claim(call, { id: call.id, ...waiting }, claim);
    return won
      ? { call: { ...call, ...claim }, text: transcript?.text ?? null }
      : null;
  }

  // Calls left in `transcribing` or `summarizing` by a crash or a restart
  // (FR-9). It counts as an attempt, so a recording that crashes the worker is
  // not retried forever.
  async releaseStale(now = new Date()): Promise<number> {
    const stale = await this.prisma.call.findMany({
      where: {
        procStatus: { in: [ProcStatus.TRANSCRIBING, ProcStatus.SUMMARIZING] },
        processingStartedAt: { lt: new Date(now.getTime() - STALE_AFTER_MS) },
      },
    });
    for (const call of stale) await this.retryLater(call, 'interrupted', now);
    return stale.length;
  }

  // FR-8: a growing pause between attempts, `failed` after the third one
  async retryLater(
    call: Call,
    reason: string,
    now = new Date(),
  ): Promise<void> {
    const back = STEP_START[call.procStatus];
    if (!back) return;

    const attempts = call.attempts + 1;
    const exhausted = attempts >= MAX_ATTEMPTS;
    await this.transition(call, {
      attempts,
      error: reason,
      procStatus: exhausted ? ProcStatus.FAILED : back,
      processingStartedAt: null,
      nextAttemptAt: exhausted
        ? null
        : new Date(now.getTime() + attempts * RETRY_STEP_MS),
    });
  }

  // the transcript and the status change together or not at all (invariant 6)
  async complete(call: Call, text: string): Promise<void> {
    // inside the callback use `tx`, never `this.prisma`: that query would run
    // outside the transaction and would not be rolled back
    await this.prisma.$transaction(async (tx) => {
      const moved = await this.transition(
        call,
        {
          procStatus: ProcStatus.TRANSCRIBED,
          attempts: 0,
          error: null,
          processingStartedAt: null,
          nextAttemptAt: null,
        },
        tx,
      );
      // a late result of an attempt that was already released writes nothing
      if (!moved) return;

      await tx.callTranscript.upsert({
        where: { callId: call.id },
        create: { callId: call.id, text },
        update: { text },
      });
    });
  }

  // The note, the ticket and the status change together or not at all
  // (invariant 6).
  // false: a late result of an attempt that was already released, nothing
  // written, no ticket created
  async finish(
    call: Call,
    analysis: CallAnalysis,
    now = new Date(),
    // the companies the model chose from (D-62)
    companies: CompanyOption[] = [],
  ): Promise<boolean> {
    // inside the callback use `tx`, never `this.prisma`
    return this.prisma.$transaction(async (tx) => {
      const moved = await this.transition(
        call,
        {
          procStatus: ProcStatus.DONE,
          hasContent: analysis.has_content,
          callSummary: analysis.call_summary,
          isTechnical: analysis.is_technical,
          error: null,
          processedAt: now,
          processingStartedAt: null,
          nextAttemptAt: null,
        },
        tx,
      );
      // a late result must not create a ticket either
      // no content: the ticket is not touched, the call has none (D-23)
      if (!moved || !analysis.has_content) return moved;

      if (call.phone === null || call.startedAt === null) {
        throw new ProcessingError('call has no phone or start time');
      }
      const ticketId = await this.tickets.apply(tx, {
        phone: call.phone,
        startedAt: call.startedAt,
        analysis,
        companies,
        now,
      });
      await tx.call.update({ where: { id: call.id }, data: { ticketId } });
      return true;
    });
  }

  async skip(call: Call, reason: string, now = new Date()): Promise<void> {
    await this.transition(call, {
      procStatus: ProcStatus.SKIPPED,
      error: reason,
      processedAt: now,
      processingStartedAt: null,
    });
  }

  // back to the start of its step without using up an attempt
  async postpone(call: Call, reason: string, now = new Date()): Promise<void> {
    const back = STEP_START[call.procStatus];
    if (!back) return;

    await this.transition(call, {
      procStatus: back,
      error: reason,
      processingStartedAt: null,
      nextAttemptAt: new Date(now.getTime() + UNAVAILABLE_PAUSE_MS),
    });
  }

  // The claim of a call by the worker and its event, together (D-86): only the
  // caller whose conditional update changed the row writes the event.
  private claim(
    call: Call,
    where: Prisma.CallWhereInput,
    data: Prisma.CallUpdateManyMutationInput & { procStatus: ProcStatus },
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.call.updateMany({ where, data });
      if (count !== 1) return false;
      await tx.callEvent.create({
        data: {
          callId: call.id,
          fromStatus: call.procStatus,
          toStatus: data.procStatus,
          attempt: call.attempts,
        },
      });
      return true;
    });
  }

  // Conditional on the status and the claim time the caller was given: a call
  // that was released and claimed again is not ours to change (D-19). The change
  // and its event (D-86) are one transaction: inside the caller's `db`, or in a
  // new one. A late result changes nothing and leaves no event.
  private async transition(
    call: Call,
    data: Prisma.CallUpdateManyMutationInput,
    db?: Prisma.TransactionClient,
  ): Promise<boolean> {
    const run = async (tx: Prisma.TransactionClient) => {
      const { count } = await tx.call.updateMany({
        where: {
          id: call.id,
          procStatus: call.procStatus,
          processingStartedAt: call.processingStartedAt,
        },
        data,
      });
      if (count !== 1) return false;
      await tx.callEvent.create({
        data: {
          callId: call.id,
          fromStatus: call.procStatus,
          toStatus:
            (data.procStatus as ProcStatus | undefined) ?? call.procStatus,
          attempt: (data.attempts as number | undefined) ?? call.attempts,
          // the reason is the same safe text the call keeps in `error`
          detail:
            typeof data.error === 'string'
              ? data.error
              : data.hasContent === false
                ? 'no content'
                : null,
        },
      });
      return true;
    };
    return db ? run(db) : this.prisma.$transaction(run);
  }

  // D-86: events older than `days` days are deleted; returns how many
  async purgeEvents(days: number, now = new Date()): Promise<number> {
    const { count } = await this.prisma.callEvent.deleteMany({
      where: { at: { lt: new Date(now.getTime() - days * 86_400_000) } },
    });
    return count;
  }
}
