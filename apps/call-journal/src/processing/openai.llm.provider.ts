import { z } from 'zod';
import {
  ANALYSIS_INSTRUCTIONS,
  NOTE_INSTRUCTIONS,
  analysisInput,
  noteInput,
} from './llm.prompt.js';
import {
  TICKET_STATUSES,
  callAnalysisSchema,
  callNoteSchema,
  type CallAnalysis,
  type CallAnalysisInput,
  type CallNote,
  type LlmProvider,
} from './llm.provider.js';
import {
  LlmAuthError,
  LlmUnavailableError,
  ProcessingError,
} from './processing.errors.js';

const DEFAULT_BASE_URL = 'https://api.openai.com';
const TIMEOUT_MS = 60 * 1000;
// a note is up to ~500 characters of Ukrainian (D-72) in JSON; Cyrillic costs
// many tokens, and too small a limit cuts the answer
const MAX_OUTPUT_TOKENS = 800;

// what the API must return; `strict` makes the model keep to it
const NOTE_FORMAT = {
  type: 'json_schema',
  name: 'call_note',
  strict: true,
  schema: {
    type: 'object',
    properties: {
      has_content: { type: 'boolean' },
      call_summary: { type: 'string' },
      is_technical: { type: 'boolean' },
    },
    required: ['has_content', 'call_summary', 'is_technical'],
    additionalProperties: false,
  },
} as const;

// an analysis has more fields (two summaries of up to ~500 and ~600 characters,
// lists, D-72): a bigger limit
const MAX_ANALYSIS_TOKENS = 2000;

interface Format {
  type: 'json_schema';
  name: string;
  strict: true;
  schema: object;
}

// Strict mode: all fields required, no extra ones. The lists of this call
// become enums; a nullable value is an enum with null in it. An empty list
// cannot be an enum, so no products = `maxItems: 0`. No allOf/oneOf/if.
// Checked by a real request on gpt-6-luna, 21.12.2026 (D-53): with candidates,
// without them, and with an empty reference. company_index has the same shape as
// ticket_id (an integer enum with null; only null when there are no companies).
const analysisFormat = (input: CallAnalysisInput): Format => ({
  type: 'json_schema',
  name: 'call_analysis',
  strict: true,
  schema: {
    type: 'object',
    properties: {
      has_content: { type: 'boolean' },
      call_summary: { type: 'string' },
      is_technical: { type: 'boolean' },
      ticket_id: {
        type: ['integer', 'null'],
        enum: [...input.candidates.map((candidate) => candidate.id), null],
      },
      ticket_summary: { type: 'string' },
      ticket_status: { type: 'string', enum: [...TICKET_STATUSES] },
      products: {
        type: 'array',
        items:
          input.products.length > 0
            ? { type: 'string', enum: input.products.map((p) => p.name) }
            : { type: 'string' },
        ...(input.products.length > 0 ? {} : { maxItems: 0 }),
      },
      request_type: {
        type: ['string', 'null'],
        enum: [...input.requestTypes, null],
      },
      // the number in the list of the request; no list = only null (D-62)
      company_index: {
        type: ['integer', 'null'],
        enum: [...input.companies.map((_, index) => index + 1), null],
      },
    },
    required: [
      'has_content',
      'call_summary',
      'is_technical',
      'ticket_id',
      'ticket_summary',
      'ticket_status',
      'products',
      'request_type',
      'company_index',
    ],
    additionalProperties: false,
  },
});

interface Task<T> {
  instructions: string;
  input: string;
  format: object;
  maxOutputTokens: number;
  // throws when the text is not a valid answer
  parse: (text: string) => T;
}

// only the parts of the Responses answer we read
const answerSchema = z.object({
  status: z.string().optional(),
  incomplete_details: z.unknown().optional(),
  output: z.array(
    z.object({
      type: z.string(),
      content: z
        .array(z.object({ type: z.string(), text: z.string().optional() }))
        .optional(),
    }),
  ),
});

// `incomplete_details.reason` (`max_output_tokens`, `content_filter`); anything
// that is not a short code is dropped, so no text of the answer gets through
const cutReason = (answer: z.infer<typeof answerSchema>): string => {
  const details = answer.incomplete_details;
  const reason =
    typeof details === 'object' && details !== null && 'reason' in details
      ? details.reason
      : undefined;
  return typeof reason === 'string' && /^[a-z_]{1,40}$/.test(reason)
    ? ` (${reason})`
    : '';
};

export interface OpenAiOptions {
  key: string;
  model: string;
  /** For tests; the default is `https://api.openai.com`. */
  baseUrl?: string;
  timeoutMs?: number;
}

interface Answer {
  status: number;
  body: string;
}

// The messages are stored and logged: no key, transcript or answer in them.
export class OpenAiLlmProvider implements LlmProvider {
  private readonly endpoint: string;
  private readonly timeoutMs: number;

  constructor(private readonly options: OpenAiOptions) {
    // a key goes into a header: anything else would throw at the first call
    if (!/^[\x21-\x7E]+$/.test(options.key)) {
      throw new Error('the OpenAI key must be printable characters, no spaces');
    }
    this.endpoint = `${(options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')}/v1/responses`;
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  }

  async writeNote(transcript: string): Promise<CallNote> {
    return this.ask({
      instructions: NOTE_INSTRUCTIONS,
      input: noteInput(transcript),
      format: NOTE_FORMAT,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      parse: (text) => callNoteSchema.parse(JSON.parse(text)),
    });
  }

  async analyzeCall(input: CallAnalysisInput): Promise<CallAnalysis> {
    const schema = callAnalysisSchema(input);
    return this.ask({
      instructions: ANALYSIS_INSTRUCTIONS,
      input: analysisInput(input),
      format: analysisFormat(input),
      maxOutputTokens: MAX_ANALYSIS_TOKENS,
      parse: (text) => schema.parse(JSON.parse(text)),
    });
  }

  // An invalid answer gets one repeat (the model may simply answer better the
  // next time). An outage, a refusal of the request or a cut answer does not:
  // another try would not help, and the queue repeats the call later anyway.
  private async ask<T>(task: Task<T>): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await this.request(task);
      if (result !== undefined) return result;
    }
    throw new ProcessingError('llm: invalid answer');
  }

  // undefined: the answer is not valid
  private async request<T>(task: Task<T>): Promise<T | undefined> {
    const { status, body } = await this.post(task);
    if (status === 401 || status === 403) {
      throw new LlmAuthError('llm: key rejected');
    }
    if (status === 408 || status === 409 || status === 429 || status >= 500) {
      throw new LlmUnavailableError(`llm: unavailable, HTTP ${status}`);
    }
    if (status !== 200) throw new ProcessingError(`llm: HTTP ${status}`);
    return this.resultOf(body, task.parse);
  }

  private resultOf<T>(body: string, parse: (text: string) => T): T | undefined {
    let answer: z.infer<typeof answerSchema>;
    try {
      answer = answerSchema.parse(JSON.parse(body));
    } catch {
      // a parser message may quote the text
      return undefined;
    }
    // Cut off (e.g. max_output_tokens): the same request would be cut again, so
    // no repeat; the reason goes to the message, but only if it is a short code.
    if (
      answer.status === 'incomplete' ||
      (answer.incomplete_details !== undefined &&
        answer.incomplete_details !== null)
    ) {
      throw new ProcessingError(`llm: answer cut off${cutReason(answer)}`);
    }
    try {
      // a failed answer may still hold well-formed but partial text
      if (answer.status !== undefined && answer.status !== 'completed') {
        return undefined;
      }
      const parts = answer.output
        .filter((item) => item.type === 'message')
        .flatMap((item) => item.content ?? []);
      if (parts.some((part) => part.type === 'refusal')) return undefined;
      const text = parts
        .filter((part) => part.type === 'output_text')
        .map((part) => part.text ?? '')
        .join('');
      return parse(text);
    } catch {
      // a parser message may quote the text
      return undefined;
    }
  }

  private async post(task: Task<unknown>): Promise<Answer> {
    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.options.key}`,
        },
        body: JSON.stringify({
          model: this.options.model,
          // the transcript is not kept on the provider's side
          store: false,
          reasoning: { effort: 'none' },
          text: { verbosity: 'low', format: task.format },
          max_output_tokens: task.maxOutputTokens,
          instructions: task.instructions,
          input: task.input,
        }),
        // the whole round trip, the body included
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      return { status: response.status, body: await response.text() };
    } catch (error) {
      // the text of a network error may name the address
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      throw new LlmUnavailableError(
        timedOut
          ? `llm: no answer in ${this.timeoutMs} ms`
          : 'llm: unreachable',
      );
    }
  }
}
