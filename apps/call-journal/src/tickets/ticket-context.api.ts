import { z } from 'zod';
import {
  CallDirection,
  ProcStatus,
  TicketStatus,
} from '../generated/prisma/client.js';

const moment = z.iso.datetime();

// D-88: what the owner may hand to an AI. No recording link, no payload, no
// operator extension, whatever the tables hold. The phone is masked unless
// `phone=full` is asked for.
export const ticketContextSchema = z.strictObject({
  ticket: z.strictObject({
    id: z.number().int(),
    contact: z.string(),
    summary: z.string(),
    status: z.enum(TicketStatus),
    isTechnical: z.boolean(),
    openedAt: moment,
    closedAt: moment.nullable(),
    updatedAt: moment,
    lastCallAt: moment,
    requestType: z.string().nullable(),
    products: z.array(z.string()),
    edrpou: z.string().nullable(),
    companyTitle: z.string().nullable(),
  }),
  // by the time of the call, the earliest first
  calls: z.array(
    z.strictObject({
      id: z.number().int(),
      startedAt: moment.nullable(),
      durationSec: z.number().int().nullable(),
      direction: z.enum(CallDirection).nullable(),
      status: z.enum(ProcStatus),
      hasContent: z.boolean().nullable(),
      isTechnical: z.boolean().nullable(),
      summary: z.string().nullable(),
      transcript: z.string().nullable(),
    }),
  ),
});

export type TicketContext = z.infer<typeof ticketContextSchema>;

export const ticketContextQuerySchema = z.strictObject({
  phone: z.enum(['masked', 'full']).default('masked'),
  format: z.enum(['json', 'markdown']).default('json'),
});
