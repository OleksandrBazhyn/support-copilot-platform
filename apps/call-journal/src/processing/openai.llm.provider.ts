import { z } from 'zod';
import { NOTE_INSTRUCTIONS, noteInput } from './llm.prompt.js';
import {
  callNoteSchema,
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
// a note is a few sentences in JSON; too small a limit cuts the answer
const MAX_OUTPUT_TOKENS = 500;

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

  // An invalid answer gets one repeat (the model may simply answer better the
  // next time). An outage or a refusal of the request does not: another try
  // would not help, and the queue repeats the call later anyway.
  async writeNote(transcript: string): Promise<CallNote> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const note = await this.requestNote(transcript);
      if (note) return note;
    }
    throw new ProcessingError('llm: invalid answer');
  }

  // undefined: the answer is not a valid note
  private async requestNote(transcript: string): Promise<CallNote | undefined> {
    const { status, body } = await this.post(transcript);
    if (status === 401 || status === 403) {
      throw new LlmAuthError('llm: key rejected');
    }
    if (status === 408 || status === 409 || status === 429 || status >= 500) {
      throw new LlmUnavailableError(`llm: unavailable, HTTP ${status}`);
    }
    if (status !== 200) throw new ProcessingError(`llm: HTTP ${status}`);
    return this.noteOf(body);
  }

  private noteOf(body: string): CallNote | undefined {
    try {
      const answer = answerSchema.parse(JSON.parse(body));
      // a cut or failed answer may still hold well-formed but partial text
      if (
        (answer.status !== undefined && answer.status !== 'completed') ||
        (answer.incomplete_details !== undefined &&
          answer.incomplete_details !== null)
      ) {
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
      return callNoteSchema.parse(JSON.parse(text));
    } catch {
      // a parser message may quote the text
      return undefined;
    }
  }

  private async post(transcript: string): Promise<Answer> {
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
          text: { verbosity: 'low', format: NOTE_FORMAT },
          max_output_tokens: MAX_OUTPUT_TOKENS,
          instructions: NOTE_INSTRUCTIONS,
          input: noteInput(transcript),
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
