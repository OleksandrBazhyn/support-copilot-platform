// FR-4: one client must not turn into two because of number formats.
// Returns null for anything that is not a Ukrainian number.
export function normalizePhone(value: string): string | null {
  if (!/^\+?[\d\s()-]+$/.test(value)) return null;

  const digits = value.replace(/\D/g, '');
  if (/^380\d{9}$/.test(digits)) return digits;
  if (/^0\d{9}$/.test(digits)) return `38${digits}`;
  return null;
}
