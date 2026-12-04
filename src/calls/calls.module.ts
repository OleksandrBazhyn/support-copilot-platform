import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CallTranscript } from './call-transcript.entity.js';
import { Call } from './call.entity.js';

@Module({
  imports: [TypeOrmModule.forFeature([Call, CallTranscript])],
})
export class CallsModule {}
