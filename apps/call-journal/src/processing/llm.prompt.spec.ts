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

  it('does not decide the thanks after closing yet (Q-TEL-1 is open)', () => {
    expect(ANALYSIS_INSTRUCTIONS.toLowerCase()).not.toContain('подяк');
  });
});
