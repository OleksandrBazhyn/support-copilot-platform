import { normalizePhone } from './normalize-phone.js';

// anonymized numbers only
describe('normalizePhone', () => {
  it.each([
    '380000000001',
    '+380000000001',
    '0000000001',
    '+38 (000) 000-00-01',
  ])('normalizes %s', (value) => {
    expect(normalizePhone(value)).toBe('380000000001');
  });

  it.each([
    '',
    '4550',
    '000000001',
    '3800000000012',
    'anonymous',
    '00a0000001',
  ])('returns null for "%s"', (value) => {
    expect(normalizePhone(value)).toBeNull();
  });
});
