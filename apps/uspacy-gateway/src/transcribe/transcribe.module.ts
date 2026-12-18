import { Module } from '@nestjs/common';
import { UspacyModule } from '../uspacy/uspacy.module.js';
import { TranscribeController } from './transcribe.controller.js';
import { TranscribeService } from './transcribe.service.js';

@Module({
  imports: [UspacyModule],
  controllers: [TranscribeController],
  providers: [TranscribeService],
})
export class TranscribeModule {}
