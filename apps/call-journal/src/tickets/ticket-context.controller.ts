import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiKeyGuard } from '../auth/api-key.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type TicketContext,
  ticketContextQuerySchema,
  ticketContextSchema,
} from './ticket-context.api.js';
import { maskContext, toMarkdown } from './ticket-context.js';
import { ticketIdSchema } from './tickets.api.js';

// D-88: a ticket with its calls, summaries and transcripts, for the owner to hand
// to an AI. Not for n8n: the other routes never give a transcript (D-1).
@Controller('api/tickets')
@UseGuards(ApiKeyGuard)
export class TicketContextController {
  constructor(private readonly prisma: PrismaService) {}

  @Get(':id/context')
  async context(
    @Param('id') rawId: string,
    @Query() rawQuery: Record<string, unknown>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TicketContext | string> {
    const id = ticketIdSchema.safeParse(rawId);
    if (!id.success) throw new BadRequestException({ error: 'invalid id' });
    const query = ticketContextQuerySchema.safeParse(rawQuery);
    // the names only: a message of zod quotes the value
    if (!query.success) {
      throw new BadRequestException({
        error: 'invalid query',
        fields: [
          ...new Set(
            query.error.issues.flatMap((issue) =>
              'keys' in issue && Array.isArray(issue.keys)
                ? (issue.keys as string[])
                : issue.path.map(String),
            ),
          ),
        ],
      });
    }

    const ticket = await this.prisma.ticket.findUnique({
      where: { id: id.data },
      include: {
        requestType: { select: { name: true } },
        products: { select: { product: { select: { name: true } } } },
        calls: {
          orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
          include: { transcript: { select: { text: true } } },
        },
      },
    });
    if (!ticket) throw new NotFoundException({ error: 'not found' });

    const context = ticketContextSchema.parse({
      ticket: {
        id: ticket.id,
        contact: ticket.contact,
        summary: ticket.summary,
        status: ticket.status,
        isTechnical: ticket.isTechnical,
        openedAt: ticket.openedAt.toISOString(),
        closedAt: ticket.closedAt?.toISOString() ?? null,
        updatedAt: ticket.updatedAt.toISOString(),
        lastCallAt: ticket.lastCallAt.toISOString(),
        requestType: ticket.requestType?.name ?? null,
        products: ticket.products
          .map(({ product }) => product.name)
          .sort((a, b) => a.localeCompare(b)),
        edrpou: ticket.edrpou,
        companyTitle: ticket.companyTitle,
      },
      calls: ticket.calls.map((call) => ({
        id: call.id,
        startedAt: call.startedAt?.toISOString() ?? null,
        durationSec: call.durationSec,
        direction: call.direction,
        status: call.procStatus,
        hasContent: call.hasContent,
        isTechnical: call.isTechnical,
        summary: call.callSummary,
        transcript: call.transcript?.text ?? null,
      })),
    });

    const answer = query.data.phone === 'full' ? context : maskContext(context);
    if (query.data.format === 'markdown') {
      res.type('text/markdown; charset=utf-8');
      return toMarkdown(answer);
    }
    return answer;
  }
}
