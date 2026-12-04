import { createHash, timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { Env } from '../config/env.validation.js';

// equal-length digests: timingSafeEqual throws on different lengths
const sha256 = (value: string) => createHash('sha256').update(value).digest();

@Injectable()
export class WebhookTokenGuard implements CanActivate {
  constructor(private readonly config: ConfigService<Env, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<Request<{ token: string }>>();
    const expected = this.config.get('WEBHOOK_TOKEN', { infer: true });

    if (timingSafeEqual(sha256(request.params.token), sha256(expected))) {
      return true;
    }
    // the same answer as for a route that does not exist (FR-1)
    throw new NotFoundException(`Cannot ${request.method} ${request.url}`);
  }
}
