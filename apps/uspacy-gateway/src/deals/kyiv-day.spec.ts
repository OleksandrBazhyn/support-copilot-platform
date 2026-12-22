import { kyivDayRange } from './kyiv-day.js';

const seconds = (...utc: [number, number, number, number?, number?, number?]) =>
  Date.UTC(...utc) / 1000;

describe('kyivDayRange', () => {
  it('is the Kyiv day in winter, UTC+2', () => {
    expect(kyivDayRange('2026-12-22')).toEqual({
      from: seconds(2026, 11, 21, 22),
      to: seconds(2026, 11, 22, 21, 59, 59),
    });
  });

  it('is the Kyiv day in summer, UTC+3', () => {
    expect(kyivDayRange('2026-07-01')).toEqual({
      from: seconds(2026, 5, 30, 21),
      to: seconds(2026, 6, 1, 20, 59, 59),
    });
  });

  it('is 23 hours long on the day the clocks go forward', () => {
    const { from, to } = kyivDayRange('2026-03-29');

    expect(from).toBe(seconds(2026, 2, 28, 22));
    expect(to - from + 1).toBe(23 * 3600);
  });

  it('is 25 hours long on the day the clocks go back', () => {
    const { from, to } = kyivDayRange('2026-10-25');

    expect(from).toBe(seconds(2026, 9, 24, 21));
    expect(to - from + 1).toBe(25 * 3600);
  });

  it('starts a day exactly where the previous one ends', () => {
    expect(kyivDayRange('2026-12-23').from).toBe(
      kyivDayRange('2026-12-22').to + 1,
    );
  });
});
