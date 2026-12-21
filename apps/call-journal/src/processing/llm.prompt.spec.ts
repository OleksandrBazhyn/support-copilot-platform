import { ANALYSIS_INSTRUCTIONS, NOTE_INSTRUCTIONS } from './llm.prompt.js';

describe('prompts', () => {
  // ANALYSIS_INSTRUCTIONS is built from NOTE_INSTRUCTIONS by replacing one
  // phrase: if the intro of the note prompt changes, a replace that matches
  // nothing would go unnoticed
  it('builds the analysis prompt from the note prompt with its intro changed', () => {
    expect(NOTE_INSTRUCTIONS).toContain('заповни три поля');
    expect(ANALYSIS_INSTRUCTIONS).toContain('заповни поля нотатки й звернення');
    expect(ANALYSIS_INSTRUCTIONS).not.toContain('заповни три поля');
  });

  it('keeps every rule of the note prompt in the analysis prompt', () => {
    const rest = NOTE_INSTRUCTIONS.replace(
      'заповни три поля',
      'заповни поля нотатки й звернення',
    );
    expect(ANALYSIS_INSTRUCTIONS.startsWith(rest)).toBe(true);
  });

  it('treats a thanks-only call as without content, unless it confirms a candidate (D-45)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain('Розмова лише з подяки');
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Якщо клієнт підтверджує, що вирішено проблему одного з кандидатів, зміст є',
    );
    // writeNote has no candidates: the rule would reject closing thanks there
    expect(NOTE_INSTRUCTIONS).not.toContain('Розмова лише з подяки');
  });

  it('closes a ticket when our side owes the client nothing (D-59)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'DONE (Завершено): ні ми, ні інший виконавець (розробник, вендор, відділ) нічого не винні клієнтові після розмови',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'далі дію виконує сам клієнт (оплатити, приїхати, спробувати, передзвонити за потреби)',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Явне підтвердження клієнта словами не потрібне',
    );
    expect(ANALYSIS_INSTRUCTIONS).not.toContain(
      'Без підтвердження клієнта не став DONE',
    );
  });

  it('does not keep a ticket open for an action of the client (D-59)', () => {
    expect(ANALYSIS_INSTRUCTIONS).not.toContain(
      'клієнт має надіслати чи спробувати щось і повідомити',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Очікування дії клієнта (оплати, візиту, дзвінка, спроби) звернення відкритим не тримає',
    );
  });

  it('keeps a promise to check or report as not DONE, and the client checking as DONE (D-59)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Якщо ми обіцяли перевірити чи повідомити результат, це не DONE',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'клієнт сам піде перевіряти без нашої обіцянки — це його дія, DONE',
    );
  });

  it('gives TASK_ASSIGNED priority when another person does the action (D-58)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Якщо цю дію виконає інша особа (розробник, вендор, інший відділ), це TASK_ASSIGNED, а не IN_PROGRESS.',
    );
  });

  it('keeps side matters out of the request type (D-58)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Додаткові справи в тій самій розмові впливають на products і ticket_summary, але не на тип.',
    );
  });

  it('keeps IN_PROGRESS for what we owe the client only (D-59)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'IN_PROGRESS (В роботі): лише коли ми щось винні клієнтові: обіцяли перевірити, передзвонити, надіслати рахунок, документ чи лист, а ще не зробили',
    );
  });

  it('chooses the request type by the main reason of the call (D-58)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Тип визначає головна причина дзвінка',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain('«Консультація»');
    expect(ANALYSIS_INSTRUCTIONS).toContain('«Видача/продовження КЕП»');
  });

  it('says a visit, an invoice or a payment do not define the type, the matter does (D-59)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Запис на візит, рахунок чи оплата самі тип не визначають: тип дає суть справи',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'видати КЕП — «Видача/продовження КЕП»',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      '«Організаційне» — для справ без продукту чи технічного питання',
    );
  });

  it('sends a problem handed to another performer to TASK_ASSIGNED, not DONE (D-59)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Якщо проблему передано іншому виконавцю — це TASK_ASSIGNED, не DONE',
    );
  });

  it('keeps a ticket open when the client sends something we then act on (D-59)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Якщо клієнт має щось надіслати чи показати, після чого ми самі маємо щось зробити (отримати документи й видати ключ, переглянути надісланий скріншот), ми винні — IN_PROGRESS',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'У DONE лишаються дії клієнта, після яких нашої роботи вже немає (оплатити, приїхати, спробувати)',
    );
  });

  it('leaves the type «Ліцензія/оплата» to a matter that is about a licence or its payment (D-59)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      '«Ліцензія/оплата» — коли суть справи саме ліцензія чи її оплата',
    );
  });
});
