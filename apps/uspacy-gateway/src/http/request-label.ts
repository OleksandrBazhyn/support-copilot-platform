import type { Request } from 'express';

const MAX_LOGGED_PATH = 100;

/**
 * "POST /transcribe": enough to tell a stale consumer from a probe. The path
 * has no query string, and it comes from the caller, so its length is capped.
 */
export const requestLabel = (request: Request): string =>
  `${request.method} ${request.path.slice(0, MAX_LOGGED_PATH)}`;
