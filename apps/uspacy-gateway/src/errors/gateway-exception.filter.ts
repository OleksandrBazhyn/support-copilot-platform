import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import {
  UspacyAuthError,
  UspacyContractError,
  UspacyUnavailableError,
} from '@support-copilot/uspacy-client';
import type { Response } from 'express';
import type { AuthenticatedRequest } from '../auth/api-key.guard.js';
import { requestLabel } from '../http/request-label.js';
import { InvalidAudioUrlError } from '../transcribe/audio-url.js';
import type { ErrorCode } from './error-codes.js';

interface Translation {
  status: number;
  error: ErrorCode;
  /** Safe to log: the client's messages hold an endpoint and a status only. */
  detail?: string;
}

// An answer is always `{ error }`: the format of Nest or of the body parser
// can quote the request, and the request holds a link that is a secret.
const translate = (exception: unknown): Translation => {
  if (exception instanceof InvalidAudioUrlError) {
    // the message names the reason (host, scheme, credentials), never the link
    return {
      status: 400,
      error: 'invalid_audio_url',
      detail: exception.message,
    };
  }
  if (exception instanceof UspacyUnavailableError) {
    return {
      status: 503,
      error: 'uspacy_unavailable',
      detail: exception.message,
    };
  }
  if (exception instanceof UspacyAuthError) {
    return { status: 502, error: 'uspacy_auth', detail: exception.message };
  }
  if (exception instanceof UspacyContractError) {
    return { status: 502, error: 'uspacy_contract', detail: exception.message };
  }
  const status = clientErrorStatus(exception);
  if (status === 401) return { status, error: 'unauthorized' };
  if (status === 404) return { status, error: 'not_found' };
  if (status === 413) return { status, error: 'payload_too_large' };
  // any other fault of the caller: the status and the code must agree
  if (status !== undefined) return { status: 400, error: 'bad_request' };
  return { status: 500, error: 'internal_error' };
};

// the status of an error that is the caller's fault: ours (HttpException) or
// the body parser's (an object with `status`)
const clientErrorStatus = (exception: unknown): number | undefined => {
  const status =
    exception instanceof HttpException
      ? exception.getStatus()
      : typeof exception === 'object' && exception !== null
        ? (exception as { status?: unknown }).status
        : undefined;
  return typeof status === 'number' && status >= 400 && status < 500
    ? status
    : undefined;
};

// Reachable without a key (a probe, a broken body): not worth a warning
const QUIET: ErrorCode[] = [
  'unauthorized', // the guard logs it, with the address
  'bad_request',
  'not_found',
  'payload_too_large',
];

@Catch()
export class GatewayExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GatewayExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<AuthenticatedRequest>();
    const response = http.getResponse<Response>();

    const { status, error, detail } = translate(exception);
    this.log(request, error, detail, exception);
    // too late to answer: a second write would only throw from in here
    if (response.headersSent) return;
    response.status(status).json({ error });
  }

  private log(
    request: AuthenticatedRequest,
    error: ErrorCode,
    detail: string | undefined,
    exception: unknown,
  ): void {
    const who = request.consumer ?? 'unknown consumer';
    const line = `${who}: ${requestLabel(request)} -> ${error}`;
    if (error === 'internal_error') {
      // the text of an unexpected error may quote data: only its class, and
      // its status when it has one
      const name =
        exception instanceof Error ? exception.name : typeof exception;
      const status = (exception as { status?: unknown } | null)?.status;
      const kind = typeof status === 'number' ? `${name}, ${status}` : name;
      this.logger.error(`${line} (${kind})`);
    } else if (!QUIET.includes(error)) {
      this.logger.warn(detail ? `${line} (${detail})` : line);
    }
  }
}
