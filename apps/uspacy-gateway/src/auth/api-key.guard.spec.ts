import {
  type ExecutionContext,
  Logger,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Env } from '../config/env.validation.js';
import { ApiKeyGuard, type AuthenticatedRequest } from './api-key.guard.js';
import { IS_PUBLIC } from './public.decorator.js';

const keys = {
  'call-journal': 'cj-q7Zr3Lm9Xv2Kd8Wn5Tb1Hc4Gs6Jy0Fp',
  n8n: 'n8-q7Zr3Lm9Xv2Kd8Wn5Tb1Hc4Gs6Jy0Fp9',
};

const createGuard = () => {
  const config = {
    get: () => Object.entries(keys).map(([name, key]) => ({ name, key })),
  } as unknown as ConfigService<Env, true>;
  return new ApiKeyGuard(config, new Reflector());
};

// route handlers: what a controller method is to the guard
const closedRoute = () => {};
const openRoute = () => {};
SetMetadata(IS_PUBLIC, true)(openRoute);

class Controller {}

const contextWith = (
  headers: Record<string, string>,
  handler: () => void = closedRoute,
) => {
  const request = {
    method: 'POST',
    path: '/transcribe',
    ip: '127.0.0.1',
    header: (name: string) => headers[name.toLowerCase()],
  } as unknown as AuthenticatedRequest;
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => handler,
    getClass: () => Controller,
  } as unknown as ExecutionContext;
  return { context, request };
};

describe('ApiKeyGuard', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(Object.entries(keys))(
    'lets %s in and records its name, not its key',
    (name, key) => {
      const { context, request } = contextWith({ 'x-api-key': key });

      expect(createGuard().canActivate(context)).toBe(true);
      expect(request.consumer).toBe(name);
    },
  );

  it.each([
    ['missing', {}],
    ['empty', { 'x-api-key': '' }],
    ['unknown', { 'x-api-key': 'zz-q7Zr3Lm9Xv2Kd8Wn5Tb1Hc4Gs6Jy0Fp' }],
    [
      'a prefix of a real key',
      { 'x-api-key': keys['call-journal'].slice(0, -1) },
    ],
    [
      'a real key with an extra character',
      { 'x-api-key': keys['call-journal'] + 'x' },
    ],
  ])(
    'rejects a %s key with a body that only says unauthorized',
    (_, headers) => {
      const { context, request } = contextWith(headers);

      let error: unknown;
      try {
        createGuard().canActivate(context);
      } catch (caught) {
        error = caught;
      }

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as UnauthorizedException).getResponse()).toEqual({
        error: 'unauthorized',
      });
      expect(request.consumer).toBeUndefined();
    },
  );

  it('lets a @Public() route in without a key, and records no consumer', () => {
    const { context, request } = contextWith({}, openRoute);

    expect(createGuard().canActivate(context)).toBe(true);
    expect(request.consumer).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not open a whole controller marked @Public() on the class', () => {
    @SetMetadata(IS_PUBLIC, true)
    class OpenController {}
    const context = contextWith({}).context;
    (context as { getClass: () => unknown }).getClass = () => OpenController;

    expect(() => createGuard().canActivate(context)).toThrow(
      UnauthorizedException,
    );
  });

  it('still asks for a key on a route that is not marked', () => {
    const { context } = contextWith({}, closedRoute);

    expect(() => createGuard().canActivate(context)).toThrow(
      UnauthorizedException,
    );
  });

  it('logs the reason and where the request came from', () => {
    const { context } = contextWith({});

    expect(() => createGuard().canActivate(context)).toThrow();

    expect(warn).toHaveBeenCalledWith(
      'Request rejected (key missing): POST /transcribe from 127.0.0.1',
    );
  });

  it('caps the length of the path it logs', () => {
    const { context, request } = contextWith({});
    (request as { path: string }).path = '/' + 'x'.repeat(5000);

    expect(() => createGuard().canActivate(context)).toThrow();

    expect(warn.mock.calls[0]![0]).toHaveLength(
      'Request rejected (key missing): POST  from 127.0.0.1'.length + 100,
    );
  });

  it('never logs a key', () => {
    const presented = 'presented-key-not-for-logs';
    const { context } = contextWith({ 'x-api-key': presented });

    expect(() => createGuard().canActivate(context)).toThrow();

    expect(warn).toHaveBeenCalledOnce();
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(presented);
    for (const key of Object.values(keys)) {
      expect(logged).not.toContain(key);
    }
  });
});
