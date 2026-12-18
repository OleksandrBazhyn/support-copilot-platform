import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { z } from 'zod';
import {
  ProcessingError,
  TranscriberAuthError,
  TranscriberUnavailableError,
} from './processing.errors.js';
import type { TranscriptionProvider } from './transcription.provider.js';

// The gateway waits for Uspacy up to 12 minutes (D-5), so this must be longer,
// or a slow transcription would be cut here while the gateway still waits.
// node:http, not fetch: fetch gives up after 5 minutes without headers.
const TIMEOUT_MS = 13 * 60 * 1000;
// an answer is a transcript or a code, nothing bigger is from the gateway
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

const transcriptSchema = z.object({ transcript: z.string() });
// the code is read only to choose an error: an unknown one is ignored, so
// nothing the gateway sends can end up in our messages
const ERROR_CODES = [
  'unauthorized',
  'invalid_audio_url',
  'uspacy_unavailable',
  'uspacy_auth',
  'uspacy_contract',
] as const;
type ErrorCode = (typeof ERROR_CODES)[number];

// `new URL('/transcribe', base)` would drop a path prefix of the base, and
// gluing a string would put the path after a query: so the parsed URL is used
const endpointOf = (base: string): URL => {
  const url = URL.parse(base);
  if (!url || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('the gateway URL must be an http or https address');
  }
  // Node would send them as a Basic Authorization header to whoever is there
  if (url.username || url.password) {
    throw new Error('the gateway URL must not hold a user name or password');
  }
  url.search = '';
  url.hash = '';
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/transcribe`;
  return url;
};

export interface GatewayOptions {
  /** For example `http://uspacy-gateway:3001`. */
  url: string;
  /** The consumer's key, without its name. */
  key: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

interface GatewayAnswer {
  status: number;
  body: string;
}

// The messages are stored and logged: no link, key or text in them.
export class GatewayTranscriptionProvider implements TranscriptionProvider {
  private readonly endpoint: URL;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;

  constructor(private readonly options: GatewayOptions) {
    this.endpoint = endpointOf(options.url);
    // a key goes into a header: anything else would throw at the first call
    if (!/^[A-Za-z0-9_-]+$/.test(options.key)) {
      throw new Error('the gateway key must be A-Z, a-z, 0-9, _ or -');
    }
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    this.maxBytes = options.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  }

  // Uspacy downloads the recording itself: only the link goes to the gateway
  async transcribe(recordingUrl: string): Promise<string> {
    const { status, body } = await this.post(recordingUrl);
    if (status === 200) return this.transcriptOf(body);
    throw this.errorFor(status, body);
  }

  private transcriptOf(body: string): string {
    try {
      // an empty transcript is a result too (D-23)
      return transcriptSchema.parse(JSON.parse(body)).transcript;
    } catch {
      // a parser message may quote the text
      throw new ProcessingError('gateway: unexpected answer');
    }
  }

  // The same words as the gateway's codes (D-49), told apart for the queue:
  // unavailable waits and may switch to Whisper; a rejected key or login, or a
  // setup fault that refuses every link, waits without Whisper (D-12);
  // anything else counts as an attempt.
  private errorFor(status: number, body: string): ProcessingError {
    const code = this.codeOf(body);
    if (code === 'unauthorized' || status === 401) {
      return new TranscriberAuthError('gateway: consumer key rejected');
    }
    if (code === 'uspacy_auth') {
      return new TranscriberAuthError('gateway: uspacy rejected its login');
    }
    if (code === 'invalid_audio_url') {
      // call-journal checked the link itself, so the two lists of hosts differ:
      // a fault of the setup that hits every call. The calls wait instead of
      // using up their attempts, and come back once the gateway is fixed.
      return new TranscriberAuthError(
        'gateway: link refused, check ALLOWED_AUDIO_HOSTS of the gateway',
      );
    }
    if (code === 'uspacy_contract') {
      return new ProcessingError('gateway: uspacy answered unexpectedly');
    }
    // 502 and 504 without a code of ours come from something in front of the
    // gateway while it restarts: an outage, not a fault of this recording
    if (code === 'uspacy_unavailable' || [502, 503, 504].includes(status)) {
      return new TranscriberUnavailableError('gateway: uspacy unavailable');
    }
    return new ProcessingError(`gateway: HTTP ${status}`);
  }

  private codeOf(body: string): ErrorCode | undefined {
    try {
      const { error } = z.object({ error: z.string() }).parse(JSON.parse(body));
      return ERROR_CODES.find((code) => code === error);
    } catch {
      return undefined;
    }
  }

  private post(recordingUrl: string): Promise<GatewayAnswer> {
    const payload = JSON.stringify({ audio_url: recordingUrl });
    const send =
      this.endpoint.protocol === 'https:' ? httpsRequest : httpRequest;
    // the whole round trip, not only a silent socket
    const signal = AbortSignal.timeout(this.timeoutMs);

    return new Promise((resolve, reject) => {
      let tooLarge = false;
      // whatever stops the request, one of our own words reaches the queue
      const fail = () => {
        if (tooLarge)
          return reject(new ProcessingError('gateway: answer is too large'));
        // the text of a network error may name the address
        reject(
          new TranscriberUnavailableError(
            signal.aborted
              ? `gateway: no answer in ${this.timeoutMs} ms`
              : 'gateway: unreachable',
          ),
        );
      };

      const call = send(
        this.endpoint,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(payload),
            'x-api-key': this.options.key,
          },
          signal,
          // a request is rare and long: a pooled socket the gateway has just
          // closed would look like an outage
          agent: false,
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > this.maxBytes) {
              tooLarge = true;
              call.destroy();
              return;
            }
            chunks.push(chunk);
          });
          response.on('error', fail);
          response.on('end', () => {
            if (tooLarge) return fail();
            resolve({
              status: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
          // a connection that closes before the end of the answer
          response.on('close', () => {
            if (tooLarge || !response.complete) fail();
          });
        },
      );
      call.on('error', fail);
      call.end(payload);
    });
  }
}
