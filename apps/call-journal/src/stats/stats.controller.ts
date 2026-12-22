import {
  BadRequestException,
  Controller,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiKeyGuard } from '../auth/api-key.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type DailyStats,
  dailyStatsQuerySchema,
  dailyStatsResponseSchema,
} from './stats.api.js';

const MAX_DAYS = 62;
const DAY_MS = 24 * 60 * 60 * 1000;

const kyivDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Kyiv',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

// the Kyiv calendar day of a moment, `YYYY-MM-DD`
const dayOf = (moment: Date): string => kyivDay.format(moment);

// D-70: day counts for the owner's hours report; n8n writes them to the sheet
@Controller('api/stats')
@UseGuards(ApiKeyGuard)
export class StatsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('daily')
  async daily(@Query() rawQuery: unknown): Promise<DailyStats> {
    const parsed = dailyStatsQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      // the paths only: the message of zod quotes the value it got
      const fields = [
        ...new Set(
          parsed.error.issues.flatMap((issue) =>
            'keys' in issue && Array.isArray(issue.keys)
              ? (issue.keys as string[])
              : [issue.path.map(String).join('.')],
          ),
        ),
      ];
      throw new BadRequestException({
        error: `invalid query: ${fields.join(', ')}`,
      });
    }
    const { from, to } = parsed.data;
    const first = Date.parse(`${from}T00:00:00Z`);
    const last = Date.parse(`${to}T00:00:00Z`);
    if (last < first || (last - first) / DAY_MS + 1 > MAX_DAYS) {
      throw new BadRequestException({ error: 'invalid query: to' });
    }

    // a margin of a day each side covers the Kyiv offset; the day of every
    // row is then taken in Kyiv time and the rest is dropped
    const gte = new Date(first - DAY_MS);
    const lt = new Date(last + 2 * DAY_MS);
    const [calls, tickets] = await Promise.all([
      this.prisma.call.findMany({
        where: {
          OR: [
            { startedAt: { gte, lt } },
            { startedAt: null, receivedAt: { gte, lt } },
          ],
        },
        select: { startedAt: true, receivedAt: true },
      }),
      this.prisma.ticket.findMany({
        where: { isTechnical: true, openedAt: { gte, lt } },
        select: { openedAt: true },
      }),
    ]);

    const days = new Map<string, { calls: number; technicalTickets: number }>();
    for (let t = first; t <= last; t += DAY_MS) {
      days.set(new Date(t).toISOString().slice(0, 10), {
        calls: 0,
        technicalTickets: 0,
      });
    }
    for (const call of calls) {
      const stats = days.get(dayOf(call.startedAt ?? call.receivedAt));
      if (stats) stats.calls += 1;
    }
    for (const ticket of tickets) {
      const stats = days.get(dayOf(ticket.openedAt));
      if (stats) stats.technicalTickets += 1;
    }

    return dailyStatsResponseSchema.parse(
      [...days].map(([date, stats]) => ({ date, ...stats })),
    );
  }
}
