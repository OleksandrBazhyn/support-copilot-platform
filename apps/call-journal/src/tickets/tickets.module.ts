import { Module } from '@nestjs/common';
import { TicketsService } from './tickets.service.js';

// D-43: the calls module works with tickets only through TicketsService
@Module({
  providers: [TicketsService],
  exports: [TicketsService],
})
export class TicketsModule {}
