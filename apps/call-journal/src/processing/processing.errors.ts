// messages are stored and logged: never put a link, phone or text in them
export class ProcessingError extends Error {}

// the transcriber is not listening, e.g. whisper still downloading its model
export class TranscriberUnavailableError extends ProcessingError {}

// the transcriber rejected our credentials: to the queue it is still an
// unavailable transcriber (the call waits), but another transcriber would not
// help, so the fallback chain does not switch on it
export class TranscriberAuthError extends TranscriberUnavailableError {}

// the LLM cannot be reached or is overloaded (network, timeout, 5xx, 429): the
// call waits without using an attempt. A class of its own, not the
// transcriber's: the two providers fail independently
export class LlmUnavailableError extends ProcessingError {}

// the LLM rejected our key: to the queue still "unavailable" (the call waits,
// D-11), but told apart so that the log can say what to fix
export class LlmAuthError extends LlmUnavailableError {}

// the gateway cannot give the companies (network, timeout, Uspacy unavailable,
// our key rejected): the call waits without using an attempt (D-11, D-62). Its
// own class: it is a different service than the LLM
export class CompaniesUnavailableError extends ProcessingError {}
