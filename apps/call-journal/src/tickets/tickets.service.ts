import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { TicketStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

// D-20: the LLM sees at most five candidates
const MAX_CANDIDATES = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface TicketCandidate {
  id: number;
  summary: string;
  status: TicketStatus;
  /** Product names. */
  products: string[];
  /** Request type name, null when it was not clear from the calls. */
  requestType: string | null;
}

@Injectable()
export class TicketsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Open tickets of this phone that the call may belong to (D-20, D-45):
   * not DONE, last call no older than TICKET_CANDIDATE_DAYS counted from the
   * call start (not from now: the queue may process a call late). The
   * boundary is inclusive; there is no upper bound. The caller passes a
   * normalized phone (as in `Call.phone`) and a valid date: a phone in another
   * form simply finds nothing.
   */
  async findCandidates(
    phone: string,
    callStartedAt: Date,
  ): Promise<TicketCandidate[]> {
    const days = this.config.get('TICKET_CANDIDATE_DAYS', { infer: true });
    const since = new Date(callStartedAt.getTime() - days * DAY_MS);

    const tickets = await this.prisma.ticket.findMany({
      where: {
        contact: phone,
        status: { not: TicketStatus.DONE },
        lastCallAt: { gte: since },
      },
      orderBy: [{ lastCallAt: 'desc' }, { id: 'desc' }],
      take: MAX_CANDIDATES,
      include: {
        requestType: true,
        products: { include: { product: true } },
      },
    });

    return tickets.map((ticket) => ({
      id: ticket.id,
      summary: ticket.summary,
      status: ticket.status,
      products: ticket.products.map((link) => link.product.name),
      requestType: ticket.requestType?.name ?? null,
    }));
  }
}
