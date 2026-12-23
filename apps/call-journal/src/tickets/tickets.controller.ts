import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiKeyGuard } from '../auth/api-key.guard.js';
import { type Prisma, TicketStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  crmNotesPutSchema,
  type TicketResponse,
  ticketIdSchema,
  ticketPatchQuerySchema,
  ticketPatchSchema,
  ticketResponseSchema,
  ticketsQuerySchema,
} from './tickets.api.js';

const ticketInclude = {
  requestType: { select: { name: true } },
  products: { select: { product: { select: { name: true } } } },
  calls: { select: { durationSec: true } },
  crmNotes: {
    select: { entity: true, entityId: true, noteId: true },
    orderBy: { id: 'asc' },
  },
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
    crmNotes: ticket.crmNotes,
    crmSyncedAt: ticket.crmSyncedAt?.toISOString() ?? null,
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
    const { status, updatedSince, crmPending, withoutEdrpou } = parsed.data;
    // a cursor would hide a ticket whose write failed once: its `updatedAt`
    // stays before the cursor and nobody asks for it again
    if (crmPending && updatedSince) {
      throw new BadRequestException({
        error: 'invalid query: crmPending, updatedSince',
      });
    }

    const where: Prisma.TicketWhereInput = {
      ...(status && { status }),
      ...(updatedSince && { updatedAt: { gte: updatedSince } }),
      ...(withoutEdrpou && { edrpou: null }),
    };
    let ids: number[] | undefined;
    if (crmPending) {
      // only closed tickets are pending: another status gives no rows
      if (status && status !== TicketStatus.DONE) return [];
      // two columns of one row cannot be compared in `where`: a light read
      // of the closed tickets decides, the full rows are read for the rest
      const closed = await this.prisma.ticket.findMany({
        where: { ...where, status: TicketStatus.DONE },
        select: {
          id: true,
          updatedAt: true,
          crmSyncedAt: true,
        },
      });
      ids = closed
        .filter(
          (ticket) =>
            ticket.crmSyncedAt === null ||
            ticket.updatedAt > ticket.crmSyncedAt,
        )
        .map((ticket) => ticket.id);
    }

    const tickets = await this.prisma.ticket.findMany({
      where: ids
        ? { ...where, status: TicketStatus.DONE, id: { in: ids } }
        : where,
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      include: ticketInclude,
    });
    return tickets.map(toResponse);
  }

  // CRM-2, D-77: n8n stores the notes it wrote and, when every card got its
  // note, the time. `updatedAt` stays as it is: moving it would make the
  // ticket pending again at once
  @Put(':id/crm-notes')
  async putCrmNotes(
    @Param('id') rawId: string,
    @Body() rawBody: unknown,
  ): Promise<TicketResponse> {
    const id = ticketIdSchema.safeParse(rawId);
    if (!id.success) throw new BadRequestException({ error: 'invalid id' });
    const body = crmNotesPutSchema.safeParse(rawBody ?? {});
    if (!body.success) {
      throw new BadRequestException({
        error: `invalid body: ${fieldsOf(body.error.issues).join(', ')}`,
      });
    }
    const { notes, syncedAt } = body.data;

    const updated = await this.prisma.$transaction(async (tx) => {
      const current = await tx.ticket.findUnique({
        where: { id: id.data },
        select: { updatedAt: true, crmSyncedAt: true },
      });
      if (!current) throw new NotFoundException({ error: 'ticket not found' });
      if (syncedAt) {
        // not later than the ticket (it would never come back as pending),
        // not older than the stored one (an old call must not replace a newer)
        if (syncedAt > current.updatedAt) {
          throw new BadRequestException({ error: 'invalid body: syncedAt' });
        }
        if (current.crmSyncedAt && current.crmSyncedAt > syncedAt) {
          throw new ConflictException({ error: 'stale syncedAt' });
        }
      }
      for (const { entity, entityId, noteId } of notes) {
        await tx.ticketCrmNote.upsert({
          where: {
            ticketId_entity_entityId: { ticketId: id.data, entity, entityId },
          },
          create: { ticketId: id.data, entity, entityId, noteId },
          update: { noteId },
        });
      }
      return tx.ticket.update({
        where: { id: id.data },
        data: syncedAt ? { crmSyncedAt: syncedAt } : {},
        include: ticketInclude,
      });
    });
    return toResponse(updated);
  }

  // D-69: a hand fix of the fields the model fills. `updatedAt` moves so the
  // sheets pick the change up on their next run
  @Patch(':id')
  async patch(
    @Param('id') rawId: string,
    @Body() rawBody: unknown,
    @Query() rawQuery: unknown,
  ): Promise<TicketResponse> {
    const id = ticketIdSchema.safeParse(rawId);
    if (!id.success) throw new BadRequestException({ error: 'invalid id' });
    const query = ticketPatchQuerySchema.safeParse(rawQuery);
    if (!query.success) {
      throw new BadRequestException({
        error: `invalid query: ${fieldsOf(query.error.issues).join(', ')}`,
      });
    }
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
    if (query.data.ifNoEdrpou && current.edrpou !== null) {
      throw new ConflictException({ error: 'edrpou already set' });
    }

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
