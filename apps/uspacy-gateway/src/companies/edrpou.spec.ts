import { edrpouOf } from './edrpou.js';

describe('edrpouOf', () => {
  it.each([
    ['plain 8 digits', '44313370', '44313370'],
    ['padded', ' 44313370 ', '44313370'],
    ['spaces inside', '44 31 33 70', '44313370'],
    ['a group of spaces', '4431 3370', '44313370'],
    ['hyphens', '12-34-56-78', '12345678'],
    ['non-breaking spaces', '4431\u00a03370', '44313370'],
    ['text before', 'ЄДРПОУ 44313370', '44313370'],
    ['text around', 'код: 3123456789 (ФОП)', '3123456789'],
    ['a number of 8 digits', 44313370, '44313370'],
    ['a number of 12 digits', 123456789012, '123456789012'],
    ['12 digits', '123456789012', '123456789012'],
    ['12 digits in groups', '1234 5678 9012', '123456789012'],
    ['the first of two codes', 'ЄДРПОУ 44313370, філія 87654321', '44313370'],
    // the rich text editor of Uspacy saves the field as HTML (the real value
    // of a company card has this shape)
    [
      'an HTML fragment',
      '<span class="text__a" style="font-size: 14px;"><span style="font-size: 14px;">12345678</span></span>',
      '12345678',
    ],
    ['an HTML fragment of 10 digits', '<p><b>1234567890</b></p>', '1234567890'],
  ])('reads %s', (_, value, code) => {
    expect(edrpouOf(value)).toBe(code);
  });

  it.each([
    ['5 digits', '12345'],
    ['9 digits', '123456789'],
    ['11 digits', '12345678901'],
    ['13 digits', '1234567890123'],
    ['9 digits as a number', 123456789],
    ['no digits', 'н/д'],
    ['empty', ''],
    [
      'long free text',
      'Клієнт ТОВ Тест, договір укладено, пише про заявку '.repeat(2) +
        'без коду',
    ],
    ['an object', { value: '44313370' }],
    ['an array', ['44313370']],
    ['a boolean', true],
    ['null', null],
    ['undefined', undefined],
  ])('gives null for %s', (_, value) => {
    expect(edrpouOf(value)).toBeNull();
  });

  it('gives null for 126 characters without a code', () => {
    const text = 'а'.repeat(126);
    expect(edrpouOf(text)).toBeNull();
  });
});
