import { Module } from '@nestjs/common';
import { UspacyModule } from '../uspacy/uspacy.module.js';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

@Module({
  imports: [UspacyModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule {}
