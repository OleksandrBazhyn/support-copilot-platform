import { z } from 'zod';
import { CallDirection } from '../generated/prisma/client.js';
import { parseKyivDate } from './parse-kyiv-date.js';

export const unitalkEventSchema = z.object({ event: z.string() });

const id = z.union([z.string().min(1), z.number().int()]).transform(String);

// the minimum needed to store a call at all
export const callIdSchema = z.object({ call: z.object({ id }) });

// who took part; loose on purpose, it runs before the payload is validated,
// so a missing field must not reject a call that has an id (invariant 1)
export const participantsSchema = z.object({
  call: z.object({
    direction: z.unknown().optional(),
    from: z.unknown().optional(),
    to: z.unknown().optional(),
  }),
});

// only the fields we use; the whole body is kept in raw_payload
export const callEndSchema = z.object({
  call: z.object({
    // IN: from = client, to = [our extension]; OUT: the other way round
    direction: z.enum(CallDirection),
    to: z.array(z.string()),
    from: z.string().min(1),
    date: z.string().transform((value, context) => {
      const date = parseKyivDate(value);
      if (date) return date;
      context.addIssue({ code: 'custom', message: 'invalid date' });
      return z.NEVER;
    }),
    secondsTalk: z.number().int().nonnegative(),
  }),
});
