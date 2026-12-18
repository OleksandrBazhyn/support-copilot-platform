/**
 * Why a link was refused. A closed list on purpose: the reason is logged and
 * the message is never built from the link, so a later edit cannot slip a
 * host or a signature into the log.
 */
export type InvalidAudioUrlReason =
  'not a URL' | 'not https' | 'has credentials' | 'host is not allowed';

/** The message is logged and sent to the consumer: it never holds the link. */
export class InvalidAudioUrlError extends Error {
  override readonly name = 'InvalidAudioUrlError';

  constructor(reason: InvalidAudioUrlReason) {
    super(`invalid audio url: ${reason}`);
  }
}

/**
 * Checks a link taken from a request and returns it in its normalized form.
 * Uspacy downloads whatever it is given, so the link must point at one of the
 * allowed hosts and nowhere else (D-47). `allowedHosts` are lowercase bare
 * host names, as validated in the environment.
 *
 * The result is a secret too: the query string usually carries the signature
 * that gives access to the recording. Pass it to Uspacy, never log or echo it.
 */
export function checkAudioUrl(
  link: unknown,
  allowedHosts: readonly string[],
): string {
  const url = typeof link === 'string' ? URL.parse(link) : null;
  if (!url) throw new InvalidAudioUrlError('not a URL');
  if (url.protocol !== 'https:') throw new InvalidAudioUrlError('not https');
  // `https://user:pass@host/` would hand credentials to whoever serves the file
  if (url.username || url.password) {
    throw new InvalidAudioUrlError('has credentials');
  }
  // `host` includes a port, so `allowed.test:8443` is not `allowed.test`
  if (!allowedHosts.includes(url.host)) {
    throw new InvalidAudioUrlError('host is not allowed');
  }
  return url.href;
}
