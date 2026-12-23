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
  // CRM-2: closed tickets whose note is not in the CRM yet or is out of date.
  // Only `true`: `false` would be a second, unspecified meaning
  crmPending: z
    .literal('true')
    .transform(() => true)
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
  // D-60: note of the ticket in the CRM; null until the first write
  crmNoteId: z.number().int().nullable(),
  crmSyncedAt: z.iso.datetime().nullable(),
});

export type TicketResponse = z.infer<typeof ticketResponseSchema>;

// Fields the owner may fix by hand. Never the contact, the dates or the call
// links: those come from the calls. A code is 8, 10 or 12 digits (D-64);
// null clears a field.
export const ticketPatchSchema = z.strictObject({
  edrpou: z
    .string()
    .trim()
    .regex(/^(\d{8}|\d{10}|\d{12})$/)
    .nullable()
    .optional(),
  companyTitle: z.string().trim().min(1).max(300).nullable().optional(),
  summary: z.string().trim().min(1).max(2000).optional(),
  status: z.enum(TicketStatus).optional(),
  isTechnical: z.boolean().optional(),
});

export type TicketPatch = z.infer<typeof ticketPatchSchema>;

// CRM-2: what n8n reports after it wrote the note. `syncedAt` is the
// `updatedAt` of the ticket that n8n read, not the time of the write: a change
// made while n8n was writing stays newer and the ticket is pending again
export const crmNotePutSchema = z.strictObject({
  noteId: z.number().int().positive(),
  syncedAt: z.iso.datetime({ offset: true }).transform((v) => new Date(v)),
});

// digits only, so `1e3`, `1.5` and `-1` are not ids
export const ticketIdSchema = z
  .string()
  .regex(/^\d{1,9}$/)
  .transform(Number)
  .pipe(z.number().int().positive());
