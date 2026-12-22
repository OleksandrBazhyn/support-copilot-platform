const KYIV = 'Europe/Kyiv';

const parts = new Intl.DateTimeFormat('en-US', {
  timeZone: KYIV,
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
});

// Kyiv's offset from UTC at an instant, in milliseconds
const offsetAt = (instant: number): number => {
  const p = Object.fromEntries(
    parts.formatToParts(instant).map((part) => [part.type, Number(part.value)]),
  ) as Record<string, number>;
  return (
    Date.UTC(p.year!, p.month! - 1, p.day!, p.hour, p.minute, p.second) -
    Math.floor(instant / 1000) * 1000
  );
};

// the instant of 00:00 in Kyiv on a calendar day (`YYYY-MM-DD`); Kyiv changes
// its clocks at night, never at midnight, so two passes find the right offset
const startOfDay = (date: string): number => {
  const [year, month, day] = date.split('-').map(Number) as [
    number,
    number,
    number,
  ];
  const asUtc = Date.UTC(year, month - 1, day);
  return asUtc - offsetAt(asUtc - offsetAt(asUtc));
};

/**
 * The Kyiv calendar day as Unix seconds, both ends included: the first
 * second of the day to the last one. `date` is a valid `YYYY-MM-DD`.
 */
export const kyivDayRange = (date: string): { from: number; to: number } => {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return {
    from: startOfDay(date) / 1000,
    to: startOfDay(next.toISOString().slice(0, 10)) / 1000 - 1,
  };
};
