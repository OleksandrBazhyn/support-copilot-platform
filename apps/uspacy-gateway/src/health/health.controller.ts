import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../auth/public.decorator.js';
import { HealthService, type HealthReport } from './health.service.js';

// Open like `call-journal`'s /health: for n8n inside the compose network, and
// the answer is one word. `auth_failed` is visible to anyone who can reach the
// port: that is the price of telling the causes apart (D-48).
//
// Docker must not act on it (no healthcheck, no `service_healthy`): a Uspacy
// outage is not a reason to flag the gateway as unhealthy, let alone to
// restart it in the middle of a transcription.
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Public()
  @Get()
  async get(
    @Res({ passthrough: true }) response: Response,
  ): Promise<HealthReport> {
    const report = await this.health.check();
    // 503, so that a probe sees the failure without reading the body. Set
    // here, not thrown: the error filter would turn it into `{ error }`.
    if (report.status !== 'ok') response.status(503);
    return report;
  }
}
