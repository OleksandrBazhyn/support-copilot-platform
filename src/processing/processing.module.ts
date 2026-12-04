import { Module } from '@nestjs/common';
import { CallsModule } from '../calls/calls.module.js';
import { ProcessingService } from './processing.service.js';

@Module({
  imports: [CallsModule],
  providers: [ProcessingService],
})
export class ProcessingModule {}
