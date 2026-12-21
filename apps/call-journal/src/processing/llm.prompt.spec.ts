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

  it('closes a ticket when the question is solved in the call, no client confirmation needed (D-58)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      "DONE (Завершено): питання розв'язано під час розмови й нічого не лишилось зробити",
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Явне підтвердження клієнта словами не потрібне',
    );
    expect(ANALYSIS_INSTRUCTIONS).not.toContain(
      'Без підтвердження клієнта не став DONE',
    );
  });

  it('does not close a ticket whose result is still unknown (D-58)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Якщо результат ще невідомий (клієнт піде перевіряти чи пробувати і сам не знає, чи допомогло), це не DONE.',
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

  it('keeps IN_PROGRESS for an explicitly unfinished action only (D-58)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'IN_PROGRESS (В роботі): лише коли розмова явно лишила незавершену дію',
    );
  });

  it('chooses the request type by the main reason of the call (D-58)', () => {
    expect(ANALYSIS_INSTRUCTIONS).toContain(
      'Тип визначає головна причина дзвінка',
    );
    expect(ANALYSIS_INSTRUCTIONS).toContain('«Консультація»');
    expect(ANALYSIS_INSTRUCTIONS).toContain('«Видача/продовження КЕП»');
  });
});
