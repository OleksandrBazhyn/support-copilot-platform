import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import type { Env } from '../config/env.validation.js';

export const API_KEY_HEADER = 'x-api-key';

const MAX_LOGGED_PATH = 100;

/**
 * `consumer` is the name, never the key. It is optional on purpose: a route
 * that is ever opened to everyone is not guarded, and its handler must not
 * assume the name is there.
 */
export type AuthenticatedRequest = Request & { consumer?: string };

// A fixed length for every key, so timingSafeEqual never throws on a
// different length and the length of a real key does not leak.
const digest = (value: string) => createHash('sha256').update(value).digest();

@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly logger = new Logger(ApiKeyGuard.name);
  private readonly consumers: { name: string; digest: Buffer }[];

  constructor(config: ConfigService<Env, true>) {
    // only digests stay in memory
    this.consumers = config
      .get('GATEWAY_KEYS', { infer: true })
      .map(({ name, key }) => ({ name, digest: digest(key) }));
  }

  canActivate(context: ExecutionContext): boolean {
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

  // `path` has no query string, and no body is read: no key or audio link
  // can reach the log, yet a stale consumer and a probe stay distinguishable.
  // The path comes from the caller, so its length is capped.
  private reject(request: Request, reason: string): never {
    this.logger.warn(
      `Request rejected (${reason}): ${request.method} ${request.path.slice(0, MAX_LOGGED_PATH)} from ${request.ip}`,
    );
    throw new UnauthorizedException({ error: 'unauthorized' });
  }
}
