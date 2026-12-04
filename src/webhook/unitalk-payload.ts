import { z } from 'zod';
import { parseKyivDate } from './parse-kyiv-date.js';

export const unitalkEventSchema = z.object({ event: z.string() });

const id = z.union([z.string().min(1), z.number().int()]).transform(String);

// the minimum needed to store a call at all
export const callIdSchema = z.object({ call: z.object({ id }) });

// only the fields we use; the whole body is kept in raw_payload
export const callEndSchema = z.object({
  call: z.object({
    direction: z.string().optional(),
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
