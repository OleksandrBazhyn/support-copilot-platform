import {
  type ArgumentsHost,
  BadRequestException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  UspacyAuthError,
  UspacyContractError,
  UspacyUnavailableError,
} from '@support-copilot/uspacy-client';
import { InvalidAudioUrlError } from '../transcribe/audio-url.js';
import { GatewayExceptionFilter } from './gateway-exception.filter.js';

const run = (exception: unknown, headersSent = false) => {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({
        method: 'POST',
        path: '/transcribe',
        consumer: 'n8n',
      }),
      getResponse: () => ({ status, headersSent }),
    }),
  } as unknown as ArgumentsHost;

  new GatewayExceptionFilter().catch(exception, host);

  return {
    status: status.mock.calls[0]?.[0],
    body: json.mock.calls[0]?.[0],
    answered: status.mock.calls.length > 0,
  };
};

describe('GatewayExceptionFilter', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [
      'an invalid link',
      new InvalidAudioUrlError('not https'),
      400,
      'invalid_audio_url',
    ],
    [
      'Uspacy unavailable',
      new UspacyUnavailableError('transcribe', 'status 503'),
      503,
      'uspacy_unavailable',
    ],
    [
      'Uspacy refusing the login',
      new UspacyAuthError('sign_in', 401),
      502,
      'uspacy_auth',
    ],
    [
      'a broken contract',
      new UspacyContractError('transcribe', 'status 418', 418),
      502,
      'uspacy_contract',
    ],
    ['a missing key', new UnauthorizedException(), 401, 'unauthorized'],
    ['an unknown path', new NotFoundException(), 404, 'not_found'],
    [
      'another HTTP error',
      new BadRequestException('quotes the link'),
      400,
      'bad_request',
    ],
    [
      'a body parser error',
      Object.assign(new Error('too big'), { status: 413 }),
      413,
      'payload_too_large',
    ],
  ])('answers %s with only its code', (_, exception, status, code) => {
    const result = run(exception);

    expect({ status: result.status, body: result.body }).toEqual({
      status,
      body: { error: code },
    });
  });

  it('answers 500 internal_error for anything else, and logs only its class', () => {
    const secret = 'https://audio.example.test/a.mp3?sig=abc';

    const result = run(new TypeError(`cannot read ${secret}`));

    expect({ status: result.status, body: result.body }).toEqual({
      status: 500,
      body: { error: 'internal_error' },
    });
    expect(error).toHaveBeenCalledWith(
      'n8n: POST /transcribe -> internal_error (TypeError)',
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain(secret);
  });

  it("answers 500 for an error with a server status too: it is not the caller's fault", () => {
    expect(run(Object.assign(new Error('x'), { status: 502 })).status).toBe(
      500,
    );
  });

  it('logs the status of an unexpected error that has one', () => {
    run(Object.assign(new Error('x'), { status: 502 }));

    expect(error).toHaveBeenCalledWith(
      'n8n: POST /transcribe -> internal_error (Error, 502)',
    );
  });

  it('does not answer twice when the response has already started', () => {
    const result = run(new TypeError('late'), true);

    expect(result.answered).toBe(false);
    expect(error).toHaveBeenCalledOnce();
  });

  it('warns why a link was refused, without the link', () => {
    run(new InvalidAudioUrlError('host is not allowed'));

    expect(warn).toHaveBeenCalledWith(
      'n8n: POST /transcribe -> invalid_audio_url (invalid audio url: host is not allowed)',
    );
  });

  it('warns about a failure of Uspacy, with the safe detail', () => {
    run(new UspacyUnavailableError('transcribe', 'status 503'));

    expect(warn).toHaveBeenCalledWith(
      'n8n: POST /transcribe -> uspacy_unavailable (uspacy transcribe: status 503)',
    );
  });

  it('keeps quiet about what any caller can cause', () => {
    run(new UnauthorizedException());
    run(new NotFoundException());

    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});
