import { Module } from '@nestjs/common';
import { CallsModule } from '../calls/calls.module.js';
import { ProcessingService } from './processing.service.js';
import { RecordingDownloader } from './recording.downloader.js';
import { TRANSCRIPTION_PROVIDER } from './transcription.provider.js';
import { WhisperTranscriptionProvider } from './whisper.transcription.provider.js';

@Module({
  imports: [CallsModule],
  providers: [
    ProcessingService,
    RecordingDownloader,
    { provide: TRANSCRIPTION_PROVIDER, useClass: WhisperTranscriptionProvider },
  ],
})
export class ProcessingModule {}
