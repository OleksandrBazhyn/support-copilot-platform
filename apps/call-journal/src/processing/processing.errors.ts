// messages are stored and logged: never put a link, phone or text in them
export class ProcessingError extends Error {}

// the transcriber is not listening, e.g. whisper still downloading its model
export class TranscriberUnavailableError extends ProcessingError {}

// the transcriber rejected our credentials: to the queue it is still an
// unavailable transcriber (the call waits), but another transcriber would not
// help, so the fallback chain does not switch on it
export class TranscriberAuthError extends TranscriberUnavailableError {}
