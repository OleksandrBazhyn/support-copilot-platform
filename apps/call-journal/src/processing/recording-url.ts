import { ProcessingError } from './processing.errors.js';

// The only host a recording may be fetched from (D-5).
const ALLOWED_HOST = 'api.unitalk.cloud';

/**
 * Checks the recording link taken from the webhook payload and returns it in
 * its normalized form. The link comes from outside, so it must never make us
 * (or Uspacy, which downloads it for the transcription) call another host.
 * The error messages are stored and logged: they never contain the link.
 */
export function recordingUrl(link: unknown): string {
  const url = typeof link === 'string' ? URL.parse(link) : null;
  if (!url) throw new ProcessingError('no recording link');
  if (url.protocol !== 'https:' || url.host !== ALLOWED_HOST) {
    throw new ProcessingError('recording link points to an unexpected host');
  }
  // the gateway refuses such a link too; a refusal there would not be this
  // call's fault and would make it wait forever
  if (url.username || url.password) {
    throw new ProcessingError('recording link must not hold credentials');
  }
  return url.href;
}
