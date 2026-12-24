import type { TicketContext } from './ticket-context.api.js';
import {
  maskContext,
  maskNumbers,
  maskPhone,
  toMarkdown,
} from './ticket-context.js';

// fixtures only
const context = (): TicketContext => ({
  ticket: {
    id: 7,
    contact: '380000000001',
    summary: 'Клієнт 380000000001 просить допомогу з КЕП.',
    status: 'IN_PROGRESS',
    isTechnical: true,
    openedAt: '2026-01-15T10:00:00.000Z',
    closedAt: null,
    updatedAt: '2026-01-15T11:00:00.000Z',
    lastCallAt: '2026-01-15T10:30:00.000Z',
    requestType: 'Консультація',
    products: ['КЕП', 'M.E.Doc'],
    edrpou: '12345678',
    companyTitle: 'ТОВ Тест',
  },
  calls: [
    {
      id: 1,
      startedAt: '2026-01-15T10:00:00.000Z',
      durationSec: 125,
      direction: 'IN',
      status: 'DONE',
      hasContent: true,
      isTechnical: true,
      summary: 'Просить допомогу.',
      transcript: 'Мій номер 380 00 000 00 01, передзвоніть.',
    },
    {
      id: 2,
      startedAt: null,
      durationSec: null,
      direction: null,
      status: 'FAILED',
      hasContent: null,
      isTechnical: null,
      summary: null,
      transcript: null,
    },
  ],
});

describe('maskPhone (D-88)', () => {
  it('keeps the last four digits', () => {
    expect(maskPhone('380000000001')).toBe('…0001');
  });

  it('hides a phone that is too short', () => {
    expect(maskPhone('123')).toBe('…');
  });
});

describe('maskNumbers (D-88)', () => {
  it.each([
    ['380000000001', 'a phone in a row'],
    ['+380 00 000 00 01', 'a phone with spaces'],
    ['(038) 000-00-01', 'a phone with brackets and dashes'],
    ['0123456789', 'a ten-digit number'],
  ])('hides %s (%s)', (number) => {
    expect(maskNumbers(`номер ${number} і все`)).toBe('номер … і все');
  });

  it('leaves a code of 8 digits and a date', () => {
    expect(maskNumbers('ЄДРПОУ 12345678, дата 24.12.2026')).toBe(
      'ЄДРПОУ 12345678, дата 24.12.2026',
    );
  });
});

describe('maskContext (D-88)', () => {
  it('leaves no phone in the ticket, the summaries or the transcripts', () => {
    const text = JSON.stringify(maskContext(context()));

    expect(text).not.toContain('380000000001');
    expect(text).not.toContain('380 00 000 00 01');
    expect(text).toContain('…0001');
  });

  it('does not change its input and keeps the rest', () => {
    const before = context();
    const masked = maskContext(before);

    expect(before).toEqual(context());
    expect(masked.ticket.edrpou).toBe('12345678');
    expect(masked.calls).toHaveLength(2);
  });
});

describe('toMarkdown (D-88)', () => {
  it('has the ticket, then every call with its summary and transcript', () => {
    const text = toMarkdown(context());

    expect(text).toContain('# Звернення №7');
    expect(text).toContain('Продукти: КЕП, M.E.Doc');
    expect(text).toContain('Компанія: ТОВ Тест (ЄДРПОУ 12345678)');
    expect(text).toContain('### Дзвінок 1 (№1)');
    expect(text).toContain('тривалість 2 хв 5 с');
    expect(text).toContain('Підсумок: Просить допомогу.');
    expect(text).toContain('Мій номер 380 00 000 00 01, передзвоніть.');
  });

  it('says plainly what is not known', () => {
    const text = toMarkdown(context());

    expect(text).toContain('### Дзвінок 2 (№2), час невідомий');
    expect(text).toContain('тривалість невідомо');
    expect(text).toContain('(немає)');
    expect(text).toContain('Закрито: ні');
  });
});
