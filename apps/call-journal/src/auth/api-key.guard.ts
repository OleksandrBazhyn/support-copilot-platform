import { createHash, timingSafeEqual } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { Env } from '../config/env.validation.js';

// the same header as in the Uspacy gateway, so n8n uses one name everywhere
export const API_KEY_HEADER = 'x-api-key';

// equal-length digests: timingSafeEqual throws on different lengths
const digest = (value: string) => createHash('sha256').update(value).digest();

/** D-1: n8n reaches /api/* only with this key. */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly expected: Buffer;

  constructor(config: ConfigService<Env, true>) {
    // only the digest stays in memory
    this.expected = digest(config.get('N8N_API_KEY', { infer: true }));
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const presented = request.header(API_KEY_HEADER);

    // no reason in the answer: a missing and a wrong key look the same
    if (presented && timingSafeEqual(digest(presented), this.expected)) {
      return true;
    }
    throw new UnauthorizedException({ error: 'unauthorized' });
  }
}
