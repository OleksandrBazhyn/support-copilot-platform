import { z } from 'zod';

// a calendar day of the owner's work, `YYYY-MM-DD`, Kyiv time; a date with a
// time or a day that does not exist (`2026-02-30`) is refused
const day = z.iso.date();

export const dailyStatsQuerySchema = z.strictObject({ from: day, to: day });

export const dailyStatsResponseSchema = z.array(
  z.strictObject({
    date: day,
    calls: z.number().int().nonnegative(),
    technicalTickets: z.number().int().nonnegative(),
  }),
);

export type DailyStats = z.infer<typeof dailyStatsResponseSchema>;
