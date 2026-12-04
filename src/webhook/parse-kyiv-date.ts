const kyiv = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Kyiv',
  dateStyle: 'short',
  timeStyle: 'medium',
});

// the Kyiv wall clock at this instant, written as if it were UTC
const wallClock = (instant: number) =>
  Date.parse(`${kyiv.format(instant).replace(' ', 'T')}Z`);

// UniTalk sends 'YYYY-MM-DD HH:mm:ss' in Kyiv time, without an offset
export function parseKyivDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return null;

  const iso = `${value.replace(' ', 'T')}.000Z`;
  const local = Date.parse(iso);
  // rejects overflows such as 30 February
  if (Number.isNaN(local) || new Date(local).toISOString() !== iso) return null;

  const offsetAt = (instant: number) => wallClock(instant) - instant;
  // the second pass corrects the offset next to a daylight saving switch
  return new Date(local - offsetAt(local - offsetAt(local)));
}
