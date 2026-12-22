import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiKeyGuard } from '../auth/api-key.guard.js';
import { type Prisma, TicketStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type TicketResponse,
  ticketIdSchema,
  ticketPatchSchema,
  ticketResponseSchema,
  ticketsQuerySchema,
} from './tickets.api.js';

const ticketInclude = {
  requestType: { select: { name: true } },
  products: { select: { product: { select: { name: true } } } },
  calls: { select: { durationSec: true } },
} satisfies Prisma.TicketInclude;

type TicketRow = Prisma.TicketGetPayload<{ include: typeof ticketInclude }>;

const toResponse = (ticket: TicketRow): TicketResponse =>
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
  });

// the paths only: the message of zod quotes the value it got
const fieldsOf = (issues: { path: PropertyKey[]; keys?: string[] }[]) => [
  ...new Set(
    issues.flatMap((issue) =>
      issue.keys ? issue.keys : [issue.path.map(String).join('.')],
    ),
  ),
];

// D-1: n8n reads tickets only through this API, with the key
@Controller('api/tickets')
@UseGuards(ApiKeyGuard)
export class TicketsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@Query() rawQuery: unknown): Promise<TicketResponse[]> {
    const parsed = ticketsQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      const fields = fieldsOf(parsed.error.issues);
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
      include: ticketInclude,
    });

    return tickets.map(toResponse);
  }

  // D-69: a hand fix of the fields the model fills. `updatedAt` moves so the
  // sheets pick the change up on their next run
  @Patch(':id')
  async patch(
    @Param('id') rawId: string,
    @Body() rawBody: unknown,
  ): Promise<TicketResponse> {
    const id = ticketIdSchema.safeParse(rawId);
    if (!id.success) throw new BadRequestException({ error: 'invalid id' });
    const body = ticketPatchSchema.safeParse(rawBody ?? {});
    if (!body.success) {
      throw new BadRequestException({
        error: `invalid body: ${fieldsOf(body.error.issues).join(', ')}`,
      });
    }
    // nothing to change is a mistake, not a quiet success
    if (Object.keys(body.data).length === 0) {
      throw new BadRequestException({ error: 'invalid body: body' });
    }

    const current = await this.prisma.ticket.findUnique({
      where: { id: id.data },
    });
    if (!current) throw new NotFoundException({ error: 'ticket not found' });

    const { edrpou, companyTitle, summary, status, isTechnical } = body.data;
    const updated = await this.prisma.ticket.update({
      where: { id: current.id },
      data: {
        updatedAt: new Date(),
        ...(edrpou !== undefined && { edrpou }),
        ...(companyTitle !== undefined && { companyTitle }),
        ...(summary !== undefined && { summary }),
        ...(isTechnical !== undefined && { isTechnical }),
        // the same rule as the queue: a done ticket closes on its last call
        ...(status !== undefined && {
          status,
          closedAt: status === TicketStatus.DONE ? current.lastCallAt : null,
        }),
      },
      include: ticketInclude,
    });
    return toResponse(updated);
  }
}
