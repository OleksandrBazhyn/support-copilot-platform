import { z } from 'zod';
import { defineEndpoint } from './endpoint.js';

// `fetch` gives up on a request whose response headers have not come in about
// 5 minutes (D-5). The limit is below that, so a slow transcription ends as
// our own UspacyUnavailableError and not as an error from `fetch`. Measured
// in TEL-0.1: 33 minutes of talk took 1 min 44 s.
export const TRANSCRIBE_TIMEOUT_MS = 4 * 60 * 1000;

export const transcribeEndpoint = defineEndpoint({
  name: 'transcribe',
  method: 'POST',
  // the trailing slash is part of the path
  path: '/ai-backend/v1/transcribe/',
  body: z.object({ audio_url: z.string() }),
  // the text arrives as HTML (`<p>`, `<b>`); it is returned untouched
  response: z.object({ transcript: z.string() }),
  timeoutMs: TRANSCRIBE_TIMEOUT_MS,
});
