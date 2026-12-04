import { Module } from '@nestjs/common';
import { WebhookController } from './webhook.controller.js';
import { WebhookService } from './webhook.service.js';
import { CallsModule } from '../calls/calls.module.js';

@Module({
  imports: [CallsModule],
  controllers: [WebhookController],
  providers: [WebhookService],
})
export class WebhookModule {}
