import { z } from 'zod';
import { defineEndpoint } from './endpoint.js';

// Uspacy answers only when the whole recording is transcribed. TEL-0.1: 33
// minutes of talk took 1 min 44 s, about 3.1 s per minute; a two-hour call is
// therefore about 6.3 minutes (extrapolated, not measured). 12 minutes covers
// about 3.8 hours, more than the 50 MiB the app accepts for a recording. The
// client does not use `fetch`, which would cut this at 300 s (D-5).
export const TRANSCRIBE_TIMEOUT_MS = 12 * 60 * 1000;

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
