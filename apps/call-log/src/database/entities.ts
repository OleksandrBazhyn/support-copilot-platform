import { CallTranscript } from '../calls/call-transcript.entity.js';
import { Call } from '../calls/call.entity.js';
import { RequestManualField } from '../requests/request-manual-field.entity.js';
import { SupportRequest } from '../requests/requests.entity.js';

// every new entity goes here; used by the app, the TypeORM CLI and the tests
export const entities = [
  Call,
  CallTranscript,
  SupportRequest,
  RequestManualField,
];
