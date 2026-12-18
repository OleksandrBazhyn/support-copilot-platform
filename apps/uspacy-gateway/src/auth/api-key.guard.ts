import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import type { Env } from '../config/env.validation.js';
import { requestLabel } from '../http/request-label.js';
import { IS_PUBLIC } from './public.decorator.js';

export const API_KEY_HEADER = 'x-api-key';

/**
 * `consumer` is the name, never the key. It is optional on purpose: a route
 * marked @Public() skips the guard, and its handler must not assume the name
 * is there.
 */
export type AuthenticatedRequest = Request & { consumer?: string };

// A fixed length for every key, so timingSafeEqual never throws on a
// different length and the length of a real key does not leak.
const digest = (value: string) => createHash('sha256').update(value).digest();

@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly logger = new Logger(ApiKeyGuard.name);
  private readonly consumers: { name: string; digest: Buffer }[];

  constructor(
    config: ConfigService<Env, true>,
    private readonly reflector: Reflector,
  ) {
    // only digests stay in memory
    this.consumers = config
      .get('GATEWAY_KEYS', { infer: true })
      .map(({ name, key }) => ({ name, digest: digest(key) }));
  }

  canActivate(context: ExecutionContext): boolean {
    // a route marked @Public() takes no key, and then has no consumer either.
    // Only the handler is read: @Public() on a class would open every route
    // added to it later.
    const isPublic = this.reflector.get<boolean | undefined>(
      IS_PUBLIC,
      context.getHandler(),
    );
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const presented = request.header(API_KEY_HEADER);

    // the reason goes to the log only; the consumer gets the same answer
    if (!presented) return this.reject(request, 'key missing');
    const consumer = this.findConsumer(presented);
    if (!consumer) return this.reject(request, 'key not recognised');

    request.consumer = consumer;
    return true;
  }

  private findConsumer(presented: string): string | undefined {
    const presentedDigest = digest(presented);
    let found: string | undefined;
    // no early exit: the time does not depend on which consumer matched
    for (const { name, digest: known } of this.consumers) {
      if (timingSafeEqual(known, presentedDigest)) found = name;
    }
    return found;
  }

  // no query string and no body are read: no key or audio link can reach the
  // log. The address tells who only inside the compose network, where each
  // container has its own; a call from the host shows as the bridge address.
  private reject(request: Request, reason: string): never {
    this.logger.warn(
      `Request rejected (${reason}): ${requestLabel(request)} from ${request.ip}`,
    );
    throw new UnauthorizedException({ error: 'unauthorized' });
  }
}
