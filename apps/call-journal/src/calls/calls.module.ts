import { Module } from '@nestjs/common';
import { TicketsModule } from '../tickets/tickets.module.js';
import { CallEventsCleanupService } from './call-events-cleanup.service.js';
import { CallsService } from './calls.service.js';

// D-43: tickets are reached through TicketsModule only
@Module({
  imports: [TicketsModule],
  providers: [CallsService, CallEventsCleanupService],
  exports: [CallsService],
})
export class CallsModule {}
