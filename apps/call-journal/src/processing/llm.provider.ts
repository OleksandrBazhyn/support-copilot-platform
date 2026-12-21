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

// Statuses are named as `TicketStatus` of the schema, but the domain interface
// does not import generated Prisma code; the caller maps (TEL-5.5).
export type CandidateStatus =
  'IN_PROGRESS' | 'TASK_ASSIGNED' | 'DONE' | 'UNPROCESSED';
// "Неопрацьовано" is never chosen by the LLM (D-20)
export const TICKET_STATUSES = [
  'IN_PROGRESS',
  'TASK_ASSIGNED',
  'DONE',
] as const;
export type TicketStatusChoice = (typeof TICKET_STATUSES)[number];

export interface CandidateTicket {
  id: number;
  summary: string;
  status: CandidateStatus;
  /** names of the products */
  products: string[];
  requestType: string | null;
  /** Name of the company of the ticket (D-62), null when it is not known. */
  companyTitle: string | null;
  /**
   * Summaries of the calls of the ticket that have one, oldest first, at most
   * ten of the latest (D-63). The model builds the ticket summary from them.
   */
  calls: Array<{ startedAt: Date; summary: string }>;
}

/** A company of the client, as the gateway gives it (D-61, D-62). */
export interface CompanyOption {
  title: string;
  edrpou: string | null;
}

export interface CallAnalysisInput {
  transcript: string;
  candidates: CandidateTicket[];
  /** the reference: the model sees the descriptions (D-27) */
  products: Array<{ name: string; description: string | null }>;
  /** names of the request types */
  requestTypes: string[];
  /**
   * The companies of the client's phone. The model sees them numbered from 1
   * and answers with the number (`company_index`); the values written to the
   * ticket come from this list, never from the model (D-62).
   */
  companies: CompanyOption[];
}

export interface CallAnalysis {
  has_content: boolean;
  call_summary: string;
  is_technical: boolean;
  ticket_id: number | null;
  ticket_summary: string;
  ticket_status: TicketStatusChoice;
  products: string[];
  request_type: string | null;
  /**
   * Number (from 1) of the company in `CallAnalysisInput.companies`, null =
   * not clear. Not checked against the list here: the writer ignores a number
   * outside it (D-62).
   */
  company_index: number | null;
}

// The lists of one call (candidates, products, types) are the only allowed
// values: the schema is built per call. Like `callNoteSchema`, it enforces the
// invariants, not the prompt (D-53).
export const callAnalysisSchema = (input: CallAnalysisInput) => {
  const ids = new Set(input.candidates.map((candidate) => candidate.id));
  const products = new Set(input.products.map((product) => product.name));
  const types = new Set(input.requestTypes);
  return (
    z
      .object({
        has_content: z.boolean(),
        call_summary: z.string(),
        is_technical: z.boolean(),
        // the ticket fields are checked below, and only for a call with
        // content: without it they are ignored (D-23)
        ticket_id: z.number().nullable(),
        // empty is allowed: for a new ticket the call_summary is used, for a
        // candidate the ticket keeps its summary (D-63)
        ticket_summary: z.string(),
        ticket_status: z.string(),
        products: z.array(z.string()),
        request_type: z.string().nullable(),
        company_index: z.number().int().nullable(),
      })
      .superRefine((value, context) => {
        if (!value.has_content) return;
        const bad =
          value.call_summary.trim() === '' ||
          (value.ticket_id !== null && !ids.has(value.ticket_id)) ||
          !(TICKET_STATUSES as readonly string[]).includes(
            value.ticket_status,
          ) ||
          value.products.some((name) => !products.has(name)) ||
          new Set(value.products).size !== value.products.length ||
          (value.request_type !== null && !types.has(value.request_type));
        if (bad) context.addIssue({ code: 'custom', message: 'invalid' });
      })
      // neutral values for a call without content: nothing reads them
      .transform((value): CallAnalysis =>
        value.has_content
          ? {
              ...value,
              ticket_status: value.ticket_status as TicketStatusChoice,
            }
          : {
              has_content: false,
              call_summary: '',
              is_technical: false,
              ticket_id: null,
              ticket_summary: '',
              ticket_status: 'IN_PROGRESS',
              products: [],
              request_type: null,
              company_index: null,
            },
      )
  );
};

export interface LlmProvider {
  /**
   * `transcript` is not empty after `trim` (an empty one is decided without
   * the LLM, D-23). An unreachable provider throws `LlmUnavailableError`, an
   * answer that is still invalid after one repeat throws `ProcessingError`.
   */
  writeNote(transcript: string): Promise<CallNote>;

  /**
   * One call: the note, and the decision which candidate ticket the call
   * belongs to (`null` = a new one), with the ticket's summary, status and
   * categories. Same errors as `writeNote`. A call without content gets the
   * neutral ticket fields, which are not to be used (D-23).
   */
  analyzeCall(input: CallAnalysisInput): Promise<CallAnalysis>;
}
