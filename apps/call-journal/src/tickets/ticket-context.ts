import type { TicketContext } from './ticket-context.api.js';

// a run of 9 digits or more, a space, a dash or a bracket between single digits
// allowed: a phone, or a number that is as good as one (an INN). A date of 8
// digits stays; a date with an hour after it is taken for a number, which is the
// safe side
const LONG_NUMBER = /[+(]?\d(?:[\s()-]{0,2}\d){8,}/g;

/** The end of a phone: "…0001". */
export const maskPhone = (phone: string): string =>
  phone.length > 4 ? `…${phone.slice(-4)}` : '…';

/** A text with every long number hidden. */
export const maskNumbers = (text: string): string =>
  text.replace(LONG_NUMBER, '…');

/** The same answer with the phone hidden in the ticket, the summaries and the transcripts. */
export const maskContext = (context: TicketContext): TicketContext => ({
  ticket: {
    ...context.ticket,
    contact: maskPhone(context.ticket.contact),
    summary: maskNumbers(context.ticket.summary),
  },
  calls: context.calls.map((call) => ({
    ...call,
    summary: call.summary === null ? null : maskNumbers(call.summary),
    transcript: call.transcript === null ? null : maskNumbers(call.transcript),
  })),
});

const minutes = (sec: number | null): string =>
  sec === null ? 'невідомо' : `${Math.floor(sec / 60)} хв ${sec % 60} с`;

/** One text for a chat with an AI: the ticket, then the calls in time order. */
export const toMarkdown = (context: TicketContext): string => {
  const { ticket, calls } = context;
  const lines = [
    `# Звернення №${ticket.id}`,
    '',
    '> Дані клієнта. Не публікуйте й не зберігайте поза цим чатом.',
    '',
    `- Клієнт: ${ticket.contact}`,
    `- Статус: ${ticket.status}`,
    `- Тип: ${ticket.requestType ?? 'не визначено'}`,
    `- Продукти: ${ticket.products.length ? ticket.products.join(', ') : 'не визначено'}`,
    `- Технічне: ${ticket.isTechnical ? 'так' : 'ні'}`,
    `- Компанія: ${ticket.companyTitle ?? 'не визначено'}${ticket.edrpou ? ` (ЄДРПОУ ${ticket.edrpou})` : ''}`,
    `- Відкрито: ${ticket.openedAt}`,
    `- Закрито: ${ticket.closedAt ?? 'ні'}`,
    '',
    '## Суть звернення',
    '',
    ticket.summary,
    '',
    `## Дзвінки (${calls.length}), від раннього до пізнього`,
  ];
  calls.forEach((call, index) => {
    lines.push(
      '',
      `### Дзвінок ${index + 1} (№${call.id}), ${call.startedAt ?? 'час невідомий'}`,
      '',
      `- Напрям: ${call.direction ?? 'невідомо'}, тривалість ${minutes(call.durationSec)}, стан обробки ${call.status}`,
      `- Підсумок: ${call.summary ?? 'немає'}`,
      '',
      '**Транскрипція:**',
      '',
      call.transcript ?? '(немає)',
    );
  });
  return `${lines.join('\n')}\n`;
};
