import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { type Prisma, TicketStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type {
  CallAnalysis,
  CompanyOption,
} from '../processing/llm.provider.js';
import { ProcessingError } from '../processing/processing.errors.js';

// D-20: the LLM sees at most five candidates
const MAX_CANDIDATES = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
// D-63: the prompt must not grow without a limit
const MAX_CANDIDATE_CALLS = 10;

export interface TicketCandidate {
  id: number;
  summary: string;
  status: TicketStatus;
  /** Product names. */
  products: string[];
  /** Request type name, null when it was not clear from the calls. */
  requestType: string | null;
  /** Name of the company of the ticket, null when it is not known (D-62). */
  companyTitle: string | null;
  /** Summaries of its calls, oldest first, the ten latest at most (D-63). */
  calls: Array<{ startedAt: Date; summary: string }>;
}

export interface TicketDictionaries {
  products: Array<{ name: string; description: string | null }>;
  requestTypes: string[];
}

export interface TicketApplication {
  /** Normalized phone of the call: the `contact` of a new ticket. */
  phone: string;
  /** Start of the call: the time of the ticket's last call and opening. */
  startedAt: Date;
  /** The LLM's answer for a call with content (D-23). */
  analysis: CallAnalysis;
  /**
   * The list the model chose the company from (D-62). The company is taken
   * from it by `analysis.company_index`, never from the model's own text.
   */
  companies: CompanyOption[];
  /** Time of the write: `updatedAt` of the ticket. */
  now: Date;
}

@Injectable()
export class TicketsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Tickets of this phone that the call may belong to (D-20, D-60): any
   * status, closed ones too (the model decides whether it is the same matter),
   * last call no older than TICKET_CANDIDATE_DAYS counted from the
   * call start (not from now: the queue may process a call late). The
   * boundary is inclusive; there is no upper bound. At most five in total:
   * open tickets first, closed ones take the remaining places; the result is
   * ordered by last call, newest first. Each carries the summaries of its ten
   * latest calls, oldest first (D-63). The caller passes a
   * normalized phone (as in `Call.phone`) and a valid date: a phone in another
   * form simply finds nothing.
   */
  async findCandidates(
    phone: string,
    callStartedAt: Date,
  ): Promise<TicketCandidate[]> {
    const days = this.config.get('TICKET_CANDIDATE_DAYS', { infer: true });
    const since = new Date(callStartedAt.getTime() - days * DAY_MS);

    const find = (status: Prisma.TicketWhereInput['status'], take: number) =>
      this.prisma.ticket.findMany({
        where: { contact: phone, lastCallAt: { gte: since }, status },
        orderBy: [{ lastCallAt: 'desc' }, { id: 'desc' }],
        take,
        include: {
          requestType: true,
          products: { include: { product: true } },
          // the latest calls with a summary; reversed below (D-63)
          calls: {
            where: {
              startedAt: { not: null },
              callSummary: { not: '' },
            },
            orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
            take: MAX_CANDIDATE_CALLS,
            select: { startedAt: true, callSummary: true },
          },
        },
      });
    // open tickets have priority: closed ones only fill the free places
    const open = await find({ not: TicketStatus.DONE }, MAX_CANDIDATES);
    const closed =
      open.length < MAX_CANDIDATES
        ? await find(TicketStatus.DONE, MAX_CANDIDATES - open.length)
        : [];
    const tickets = [...open, ...closed].sort(
      (a, b) => b.lastCallAt.getTime() - a.lastCallAt.getTime() || b.id - a.id,
    );

    return tickets.map((ticket) => ({
      id: ticket.id,
      summary: ticket.summary,
      status: ticket.status,
      products: ticket.products.map((link) => link.product.name),
      requestType: ticket.requestType?.name ?? null,
      companyTitle: ticket.companyTitle,
      calls: ticket.calls
        .flatMap(({ startedAt, callSummary }) =>
          startedAt && callSummary?.trim()
            ? [{ startedAt, summary: callSummary }]
            : [],
        )
        .reverse(),
    }));
  }

  /** The reference lists the LLM may choose from (D-27). */
  async dictionaries(): Promise<TicketDictionaries> {
    const [products, requestTypes] = await Promise.all([
      this.prisma.product.findMany({ orderBy: { id: 'asc' } }),
      this.prisma.requestType.findMany({ orderBy: { id: 'asc' } }),
    ]);
    return {
      products: products.map(({ name, description }) => ({
        name,
        description,
      })),
      requestTypes: requestTypes.map(({ name }) => name),
    };
  }

  /**
   * Writes the result of a call with content to a ticket (D-20) and returns
   * the id of the ticket the call belongs to. Opens no transaction: it runs in
   * the caller's `tx`, so the ticket and the call's status change together
   * (invariant 6). The ticket the LLM chose is updated, a closed one too
   * (D-60: `closedAt` is set or cleared by the new status); if it is gone or
   * belongs to another phone, a new one is created. A name that is
   * not in the reference fails the whole transaction.
   */
  async apply(
    tx: Prisma.TransactionClient,
    { phone, startedAt, analysis, companies, now }: TicketApplication,
  ): Promise<number> {
    const productIds = await this.productIds(tx, analysis.products);
    const requestTypeId = await this.requestTypeId(tx, analysis.request_type);
    const status = TicketStatus[analysis.ticket_status];
    const company = this.company(analysis.company_index, companies);
    const current =
      analysis.ticket_id === null
        ? null
        : await tx.ticket.findUnique({ where: { id: analysis.ticket_id } });
    if (current && current.contact === phone) {
      // a call processed out of order does not move the date back (D-22)
      const lastCallAt =
        startedAt > current.lastCallAt ? startedAt : current.lastCallAt;
      await tx.ticket.update({
        where: { id: current.id },
        data: {
          // an empty summary of the model keeps the ticket's own (D-63)
          summary: analysis.ticket_summary.trim() || current.summary,
          status,
          updatedAt: now,
          lastCallAt,
          isTechnical: current.isTechnical || analysis.is_technical,
          requestTypeId,
          // a chosen company replaces the old one; none chosen keeps it; the
          // same company without a code keeps the code it has (D-62)
          ...(company && {
            edrpou:
              company.edrpou ??
              (current.companyTitle === company.title ? current.edrpou : null),
            companyTitle: company.title,
          }),
          closedAt: status === TicketStatus.DONE ? lastCallAt : null,
          // the full set replaces the old one (D-21)
          products: {
            deleteMany: {},
            create: productIds.map((productId) => ({ productId })),
          },
        },
      });
      return current.id;
    }

    const created = await tx.ticket.create({
      data: {
        contact: phone,
        // the model leaves the summary of a new ticket empty: it is the note
        // of the call itself (D-63)
        summary: analysis.ticket_summary.trim() || analysis.call_summary,
        status,
        openedAt: startedAt,
        lastCallAt: startedAt,
        closedAt: status === TicketStatus.DONE ? startedAt : null,
        updatedAt: now,
        isTechnical: analysis.is_technical,
        requestTypeId,
        edrpou: company?.edrpou ?? null,
        companyTitle: company?.title ?? null,
        products: { create: productIds.map((productId) => ({ productId })) },
      },
    });
    return created.id;
  }

  // The model gives a number from 1; a number outside the list (or a list
  // that is empty) is not an error: the company is simply not written (D-62).
  private company(
    index: number | null,
    companies: CompanyOption[],
  ): CompanyOption | null {
    if (index === null || !Number.isInteger(index)) return null;
    return companies[index - 1] ?? null;
  }

  private async productIds(
    tx: Prisma.TransactionClient,
    names: string[],
  ): Promise<number[]> {
    const unique = [...new Set(names)];
    const found = await tx.product.findMany({
      where: { name: { in: unique } },
    });
    // no name in the message: it comes from a model, not from us
    if (found.length !== unique.length) {
      throw new ProcessingError('product is not in the reference');
    }
    return found.map((product) => product.id);
  }

  private async requestTypeId(
    tx: Prisma.TransactionClient,
    name: string | null,
  ): Promise<number | null> {
    if (name === null) return null;
    const found = await tx.requestType.findUnique({ where: { name } });
    if (!found)
      throw new ProcessingError('request type is not in the reference');
    return found.id;
  }
}
