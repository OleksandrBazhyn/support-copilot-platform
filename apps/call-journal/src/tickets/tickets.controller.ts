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
  type TicketResponse,
  ticketResponseSchema,
  ticketsQuerySchema,
} from './tickets.api.js';

// D-1: n8n reads tickets only through this API, with the key
@Controller('api/tickets')
@UseGuards(ApiKeyGuard)
export class TicketsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@Query() rawQuery: unknown): Promise<TicketResponse[]> {
    const parsed = ticketsQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      // the paths only: the message of zod quotes the value it got
      const fields = [
        ...new Set(parsed.error.issues.map((issue) => issue.path.join('.'))),
      ];
      throw new BadRequestException({
        error: `invalid query: ${fields.join(', ')}`,
      });
    }
    const { status, updatedSince } = parsed.data;

    const tickets = await this.prisma.ticket.findMany({
      where: {
        ...(status && { status }),
        ...(updatedSince && { updatedAt: { gte: updatedSince } }),
      },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      include: {
        requestType: { select: { name: true } },
        products: { select: { product: { select: { name: true } } } },
        calls: { select: { durationSec: true } },
      },
    });

    return tickets.map((ticket) =>
      ticketResponseSchema.parse({
        id: ticket.id,
        contact: ticket.contact,
        summary: ticket.summary,
        status: ticket.status,
        isTechnical: ticket.isTechnical,
        openedAt: ticket.openedAt.toISOString(),
        closedAt: ticket.closedAt?.toISOString() ?? null,
        updatedAt: ticket.updatedAt.toISOString(),
        lastCallAt: ticket.lastCallAt.toISOString(),
        callsCount: ticket.calls.length,
        callSeconds: ticket.calls.reduce(
          (sum, call) => sum + (call.durationSec ?? 0),
          0,
        ),
        products: ticket.products
          .map(({ product }) => product.name)
          .sort((a, b) => a.localeCompare(b)),
        requestType: ticket.requestType?.name ?? null,
        edrpou: ticket.edrpou,
        companyTitle: ticket.companyTitle,
      }),
    );
  }
}
