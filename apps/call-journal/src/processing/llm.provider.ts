import { z } from 'zod';

export const LLM_PROVIDER = Symbol('LLM_PROVIDER');

// What the LLM says about one call. Only domain words: nothing of a provider's
// request or answer leaves its adapter (D-51).
export const callNoteSchema = z
  .object({
    has_content: z.boolean(),
    call_summary: z.string(),
    is_technical: z.boolean(),
  })
  // a call with content needs a note: an empty one is an invalid answer
  // (one repeat), not an empty note in the CRM
  .refine((note) => !note.has_content || note.call_summary.trim() !== '')
  // a call without content is never technical and has no note (D-23): enforced
  // here, not left to the prompt, whatever the provider says
  .transform((note) =>
    note.has_content
      ? note
      : { ...note, call_summary: '', is_technical: false },
  );

export type CallNote = z.infer<typeof callNoteSchema>;

export interface LlmProvider {
  /**
   * `transcript` is not empty after `trim` (an empty one is decided without
   * the LLM, D-23). An unreachable provider throws `LlmUnavailableError`, an
   * answer that is still invalid after one repeat throws `ProcessingError`.
   */
  writeNote(transcript: string): Promise<CallNote>;
}
