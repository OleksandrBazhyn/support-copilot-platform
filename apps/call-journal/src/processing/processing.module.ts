import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UspacyClient } from '@support-copilot/uspacy-client';
import { CallsModule } from '../calls/calls.module.js';
import type { Env } from '../config/env.validation.js';
import { FallbackTranscriptionProvider } from './fallback.transcription.provider.js';
import { ProcessingService } from './processing.service.js';
import { RecordingDownloader } from './recording.downloader.js';
import {
  TRANSCRIPTION_PROVIDER,
  type TranscriptionProvider,
} from './transcription.provider.js';
import { UspacyTranscriptionProvider } from './uspacy.transcription.provider.js';
import { WhisperTranscriptionProvider } from './whisper.transcription.provider.js';

// Whisper is a spare: without WHISPER_URL it is off (D-12)
export const createTranscriber = (
  uspacy: UspacyClient | undefined,
  config: ConfigService<Env, true>,
  recordings: RecordingDownloader,
): TranscriptionProvider =>
  new FallbackTranscriptionProvider(
    new UspacyTranscriptionProvider(uspacy),
    config.get('WHISPER_URL', { infer: true })
      ? new WhisperTranscriptionProvider(config, recordings)
      : undefined,
  );

@Module({
  imports: [CallsModule],
  providers: [
    ProcessingService,
    RecordingDownloader,
    // one client, so one Uspacy session, for the whole app
    {
      provide: UspacyClient,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const domain = config.get('USPACY_DOMAIN', { infer: true });
        const email = config.get('USPACY_EMAIL', { infer: true });
        const password = config.get('USPACY_PASSWORD', { infer: true });
        // validateEnv requires all three while processing is on
        if (!domain || !email || !password) return undefined;
        return new UspacyClient({
          baseUrl: `https://${domain}`,
          email,
          password,
        });
      },
    },
    {
      provide: TRANSCRIPTION_PROVIDER,
      inject: [UspacyClient, ConfigService, RecordingDownloader],
      useFactory: createTranscriber,
    },
  ],
})
export class ProcessingModule {}
