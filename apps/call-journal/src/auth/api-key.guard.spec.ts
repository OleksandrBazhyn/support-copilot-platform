import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { ApiKeyGuard } from './api-key.guard.js';

const key = 'n8-q7Zr3Lm9Xv2Kd8Wn5Tb1Hc4Gs6Jy0Fp9';

const guard = new ApiKeyGuard({
  get: () => key,
} as unknown as ConfigService<Env, true>);

const contextWith = (headers: Record<string, string>) =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({
        header: (name: string) => headers[name.toLowerCase()],
      }),
    }),
  }) as unknown as ExecutionContext;

describe('ApiKeyGuard', () => {
  it('lets a request with the right key in', () => {
    expect(guard.canActivate(contextWith({ 'x-api-key': key }))).toBe(true);
  });

  it.each([
    ['no key', {}],
    ['an empty key', { 'x-api-key': '' }],
    ['a wrong key', { 'x-api-key': `${key}x` }],
    ['a shorter key', { 'x-api-key': key.slice(1) }],
  ])('rejects %s with 401 and { error }', (_case, headers) => {
    let thrown: unknown;
    try {
      guard.canActivate(contextWith(headers));
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(UnauthorizedException);
    expect((thrown as UnauthorizedException).getResponse()).toEqual({
      error: 'unauthorized',
    });
  });
});
