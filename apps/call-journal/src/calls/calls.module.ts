import { Module } from '@nestjs/common';
import { TicketsModule } from '../tickets/tickets.module.js';
import { CallsService } from './calls.service.js';

// D-43: tickets are reached through TicketsModule only
@Module({
  imports: [TicketsModule],
  providers: [CallsService],
  exports: [CallsService],
})
export class CallsModule {}
