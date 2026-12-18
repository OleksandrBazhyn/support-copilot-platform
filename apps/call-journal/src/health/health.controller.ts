import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { HealthService, type HealthReport } from './health.service.js';

// Not behind the key and not routed through the tunnel (only /webhook/* is):
// it is for Docker and for n8n inside the compose network.
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  async get(): Promise<HealthReport> {
    const report = await this.health.check();
    // 503, so that a probe sees the failure without reading the body
    if (report.status === 'error')
      throw new ServiceUnavailableException(report);
    return report;
  }
}
