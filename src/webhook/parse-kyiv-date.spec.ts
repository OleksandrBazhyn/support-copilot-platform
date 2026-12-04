import { parseKyivDate } from './parse-kyiv-date.js';

describe('parseKyivDate', () => {
  it.each([
    ['winter, UTC+2', '2026-01-15 10:00:00', '2026-01-15T08:00:00.000Z'],
    ['summer, UTC+3', '2026-07-15 10:00:00', '2026-07-15T07:00:00.000Z'],
    [
      'after the spring switch',
      '2026-03-29 05:00:00',
      '2026-03-29T02:00:00.000Z',
    ],
    ['midnight', '2026-01-15 00:00:00', '2026-01-14T22:00:00.000Z'],
  ])('converts %s', (_case, value, expected) => {
    expect(parseKyivDate(value)?.toISOString()).toBe(expected);
  });

  it.each(['', '2026-01-15', '2026-13-01 10:00:00', '2026-02-30 10:00:00'])(
    'returns null for "%s"',
    (value) => {
      expect(parseKyivDate(value)).toBeNull();
    },
  );
});
