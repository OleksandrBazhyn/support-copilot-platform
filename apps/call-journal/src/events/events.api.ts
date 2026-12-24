import { z } from 'zod';
import { ProcStatus } from '../generated/prisma/client.js';

// the id of a call in the database: digits only, so that "1e3" and "1.5" are
// not taken for numbers
export const callIdSchema = z
  .string()
  .regex(/^[1-9]\d{0,9}$/)
  .transform(Number);

const status = z.enum(ProcStatus);
const moment = z.iso.datetime();

// D-86: the answer is these schemas and nothing else. No phone, no payload, no
// recording link, no transcript, whatever the tables hold.
export const callEventsResponseSchema = z.strictObject({
  call: z.strictObject({
    id: z.number().int(),
    unitalkCallId: z.string(),
    status,
    attempts: z.number().int(),
    startedAt: moment.nullable(),
    durationSec: z.number().int().nullable(),
    nextAttemptAt: moment.nullable(),
    error: z.string().nullable(),
    ticketId: z.number().int().nullable(),
  }),
  events: z.array(
    z.strictObject({
      at: moment,
      from: status.nullable(),
      to: status,
      attempt: z.number().int(),
      detail: z.string().nullable(),
    }),
  ),
});

export type CallEventsResponse = z.infer<typeof callEventsResponseSchema>;

export const queueResponseSchema = z.strictObject({
  // all calls, by the state they are in now
  counts: z.strictObject(
    Object.fromEntries(
      Object.values(ProcStatus).map((name) => [name, z.number().int()]),
    ) as Record<ProcStatus, z.ZodNumber>,
  ),
  // pending or transcribed: `due` can be taken now, `resting` waits for the
  // time of its next attempt (a pause after a failure or an unavailable service)
  waiting: z.strictObject({
    due: z.number().int(),
    resting: z.number().int(),
    oldestDueAt: moment.nullable(),
  }),
  // transcribing or summarizing for over 10 minutes: the worker will release them
  stale: z.number().int(),
  failedLast24h: z.number().int(),
  // at most 20 calls to look at: failed in the last 24 hours and stale ones,
  // oldest first; the events of a call: /api/calls/:id/events
  attention: z.array(
    z.strictObject({
      id: z.number().int(),
      status,
      since: moment,
      detail: z.string().nullable(),
    }),
  ),
});

export type QueueResponse = z.infer<typeof queueResponseSchema>;
