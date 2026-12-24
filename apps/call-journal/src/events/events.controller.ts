import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  UseGuards,
} from '@nestjs/common';
import { ApiKeyGuard } from '../auth/api-key.guard.js';
import { STALE_AFTER_MS } from '../calls/calls.service.js';
import { ProcStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type CallEventsResponse,
  callEventsResponseSchema,
  callIdSchema,
  type QueueResponse,
  queueResponseSchema,
} from './events.api.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const ATTENTION_LIMIT = 20;
const WAITING = [ProcStatus.PENDING, ProcStatus.TRANSCRIBED];
const IN_WORK = [ProcStatus.TRANSCRIBING, ProcStatus.SUMMARIZING];

// D-86: how the owner (and n8n) sees the execution: the way of one call and
// the state of the whole queue
@Controller('api')
@UseGuards(ApiKeyGuard)
export class EventsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('calls/:id/events')
  async events(@Param('id') rawId: string): Promise<CallEventsResponse> {
    const id = callIdSchema.safeParse(rawId);
    if (!id.success) throw new BadRequestException({ error: 'invalid id' });

    const call = await this.prisma.call.findUnique({
      where: { id: id.data },
      include: { events: { orderBy: { id: 'asc' } } },
    });
    if (!call) throw new NotFoundException({ error: 'not found' });

    return callEventsResponseSchema.parse({
      call: {
        id: call.id,
        unitalkCallId: call.unitalkCallId,
        status: call.procStatus,
        attempts: call.attempts,
        startedAt: call.startedAt?.toISOString() ?? null,
        durationSec: call.durationSec,
        nextAttemptAt: call.nextAttemptAt?.toISOString() ?? null,
        error: call.error,
        ticketId: call.ticketId,
      },
      events: call.events.map((event) => ({
        at: event.at.toISOString(),
        from: event.fromStatus,
        to: event.toStatus,
        attempt: event.attempt,
        detail: event.detail,
      })),
    });
  }

  @Get('queue')
  async queue(): Promise<QueueResponse> {
    const now = new Date();
    const day = new Date(now.getTime() - DAY_MS);
    const staleBefore = new Date(now.getTime() - STALE_AFTER_MS);
    const due = {
      procStatus: { in: WAITING },
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
    };
    const stale = {
      procStatus: { in: IN_WORK },
      processingStartedAt: { lt: staleBefore },
    };

    const [byStatus, dueCount, oldestDue, resting, staleCalls, failed] =
      await Promise.all([
        this.prisma.call.groupBy({
          by: ['procStatus'],
          _count: { _all: true },
        }),
        this.prisma.call.count({ where: due }),
        this.prisma.call.findFirst({
          where: due,
          orderBy: { receivedAt: 'asc' },
          select: { receivedAt: true },
        }),
        this.prisma.call.count({
          where: {
            procStatus: { in: WAITING },
            nextAttemptAt: { gt: now },
          },
        }),
        this.prisma.call.findMany({
          where: stale,
          orderBy: { processingStartedAt: 'asc' },
          take: ATTENTION_LIMIT,
          select: { id: true, procStatus: true, processingStartedAt: true },
        }),
        this.prisma.callEvent.findMany({
          where: { toStatus: ProcStatus.FAILED, at: { gte: day } },
          orderBy: { at: 'asc' },
          select: { callId: true, at: true, detail: true },
        }),
      ]);

    const counts = Object.fromEntries(
      Object.values(ProcStatus).map((name) => [name, 0]),
    ) as Record<ProcStatus, number>;
    for (const row of byStatus) counts[row.procStatus] = row._count._all;
    const staleCount = await this.prisma.call.count({ where: stale });

    const attention = [
      ...failed.map((event) => ({
        id: event.callId,
        status: ProcStatus.FAILED,
        since: event.at.toISOString(),
        detail: event.detail,
      })),
      ...staleCalls.map((call) => ({
        id: call.id,
        status: call.procStatus,
        since: (call.processingStartedAt as Date).toISOString(),
        detail: null,
      })),
    ]
      .sort((a, b) => a.since.localeCompare(b.since))
      .slice(0, ATTENTION_LIMIT);

    return queueResponseSchema.parse({
      counts,
      waiting: {
        due: dueCount,
        resting,
        oldestDueAt: oldestDue?.receivedAt.toISOString() ?? null,
      },
      stale: staleCount,
      failedLast24h: failed.length,
      attention,
    });
  }
}
