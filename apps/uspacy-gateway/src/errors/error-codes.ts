/**
 * What a consumer sees in `{ "error": ... }`: the whole error contract.
 *
 * - `invalid_audio_url` also covers a body that was not read as JSON (another
 *   `Content-Type`, no body): there is no `audio_url` to check;
 * - `uspacy_contract` also covers an answer of Uspacy that says the recording
 *   itself is unusable (a 4xx): it is not an outage, and a retry will not help;
 * - `bad_request` is any other fault of the caller, always with status 400.
 */
export type ErrorCode =
  | 'unauthorized'
  | 'invalid_audio_url'
  | 'uspacy_unavailable'
  | 'uspacy_auth'
  | 'uspacy_contract'
  | 'bad_request'
  | 'not_found'
  | 'payload_too_large'
  | 'internal_error';
