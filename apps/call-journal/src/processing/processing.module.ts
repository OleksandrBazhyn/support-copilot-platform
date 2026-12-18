import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CallsModule } from '../calls/calls.module.js';
import type { Env } from '../config/env.validation.js';
import { FallbackTranscriptionProvider } from './fallback.transcription.provider.js';
import { GatewayTranscriptionProvider } from './gateway.transcription.provider.js';
import { ProcessingError } from './processing.errors.js';
import { ProcessingService } from './processing.service.js';
import { RecordingDownloader } from './recording.downloader.js';
import {
  TRANSCRIPTION_PROVIDER,
  type TranscriptionProvider,
} from './transcription.provider.js';
import { WhisperTranscriptionProvider } from './whisper.transcription.provider.js';

// only when processing is off can the gateway be unset (validateEnv), and then
// nothing calls transcribe
const unconfigured: TranscriptionProvider = {
  transcribe: () =>
    Promise.reject(new ProcessingError('gateway is not configured')),
};

// Whisper is a spare: without WHISPER_URL it is off (D-12)
export const createTranscriber = (
  config: ConfigService<Env, true>,
  recordings: RecordingDownloader,
): TranscriptionProvider => {
  const url = config.get('USPACY_GATEWAY_URL', { infer: true });
  const key = config.get('USPACY_GATEWAY_KEY', { infer: true });
  return new FallbackTranscriptionProvider(
    url && key ? new GatewayTranscriptionProvider({ url, key }) : unconfigured,
    config.get('WHISPER_URL', { infer: true })
      ? new WhisperTranscriptionProvider(config, recordings)
      : undefined,
  );
};

@Module({
  imports: [CallsModule],
  providers: [
    ProcessingService,
    RecordingDownloader,
    {
      provide: TRANSCRIPTION_PROVIDER,
      inject: [ConfigService, RecordingDownloader],
      useFactory: createTranscriber,
    },
  ],
})
export class ProcessingModule {}
