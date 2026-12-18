// None of these errors carries a request or response body or a token in its
// message: only the endpoint name, a status code and field paths, so they are
// safe to log. The one exception is `cause` of a network failure: the error
// from `fetch` may name the host and port.

/** Network failure, 5xx, 429: Uspacy is not reachable right now. Retry later. */
export class UspacyUnavailableError extends Error {
  override readonly name = 'UspacyUnavailableError';

  constructor(
    readonly endpoint: string,
    detail: string,
    options?: ErrorOptions,
  ) {
    super(`uspacy ${endpoint}: ${detail}`, options);
  }
}

/** 401 / 403: the credentials are not accepted. */
export class UspacyAuthError extends Error {
  override readonly name = 'UspacyAuthError';

  constructor(
    readonly endpoint: string,
    readonly status: number,
  ) {
    super(`uspacy ${endpoint}: not authorized (${status})`);
  }
}

/** Uspacy answered, but not the way the endpoint declaration says. */
export class UspacyContractError extends Error {
  override readonly name = 'UspacyContractError';

  constructor(
    readonly endpoint: string,
    detail: string,
    readonly status?: number,
  ) {
    super(`uspacy ${endpoint}: ${detail}`);
  }
}
