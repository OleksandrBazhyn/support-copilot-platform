import { Module } from '@nestjs/common';
import { TicketContextController } from './ticket-context.controller.js';
import { TicketsController } from './tickets.controller.js';
import { TicketsService } from './tickets.service.js';

// D-43: the calls module works with tickets only through TicketsService
@Module({
  controllers: [TicketsController, TicketContextController],
  providers: [TicketsService],
  exports: [TicketsService],
})
export class TicketsModule {}
