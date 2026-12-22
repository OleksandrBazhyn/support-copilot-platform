import { z } from 'zod';
import { TicketStatus } from '../generated/prisma/client.js';

// An empty value is a mistake, not "no filter": n8n would silently get every
// ticket instead of the ones it asked for.
export const ticketsQuerySchema = z.strictObject({
  status: z.enum(TicketStatus).optional(),
  // a time zone is required: a date without one means different moments on
  // different machines. `offset` allows `+02:00` besides `Z`
  updatedSince: z.iso
    .datetime({ offset: true })
    .transform((value) => new Date(value))
    .optional(),
});

export type TicketsQuery = z.infer<typeof ticketsQuerySchema>;

// D-1, D-14: the answer is this schema and nothing else. There are no
// transcripts and no recording links in it, whatever the tables hold.
export const ticketResponseSchema = z.strictObject({
  id: z.number().int(),
  contact: z.string(),
  summary: z.string(),
  status: z.enum(TicketStatus),
  isTechnical: z.boolean(),
  openedAt: z.iso.datetime(),
  closedAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime(),
  lastCallAt: z.iso.datetime(),
  callsCount: z.number().int(),
  // talk time of the ticket's calls, seconds; a call without a duration adds 0
  callSeconds: z.number().int().nonnegative(),
  products: z.array(z.string()),
  requestType: z.string().nullable(),
  edrpou: z.string().nullable(),
  companyTitle: z.string().nullable(),
});

export type TicketResponse = z.infer<typeof ticketResponseSchema>;
