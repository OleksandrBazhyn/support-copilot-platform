// The Uspacy EDRPOU field is free text. A code has 8, 10 or (rarely) 12
// digits; longer digit runs are not codes. Longest alternative first.
const CODE = /(?<!\d)(\d{12}|\d{10}|\d{8})(?!\d)/;
// spaces, non-breaking spaces and hyphens between digits: `44 31 33 70`
const SEPARATORS = /(?<=\d)[\s\u00a0-]+(?=\d)/g;

/**
 * The code out of a dirty field value, or null. Only the code leaves the
 * gateway, so the text around it never reaches the LLM prompt (D-64). The
 * first code wins; the value is searched as written first, so two codes
 * split by a space are not glued into one number.
 */
export const edrpouOf = (value: unknown): string | null => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value);
  const found = CODE.exec(text) ?? CODE.exec(text.replace(SEPARATORS, ''));
  return found ? found[1] : null;
};
