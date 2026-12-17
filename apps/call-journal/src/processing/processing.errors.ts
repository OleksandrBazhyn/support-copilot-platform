// messages are stored and logged: never put a link, phone or text in them
export class ProcessingError extends Error {}

// whisper is not listening yet, e.g. still downloading its model
export class TranscriberUnavailableError extends ProcessingError {}
