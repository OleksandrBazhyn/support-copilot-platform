import { Injectable, Logger } from '@nestjs/common';
import {
  TranscriberAuthError,
  TranscriberUnavailableError,
} from './processing.errors.js';
import type { TranscriptionProvider } from './transcription.provider.js';

// D-12: Whisper takes over only when the main transcriber is unreachable
@Injectable()
export class FallbackTranscriptionProvider implements TranscriptionProvider {
  private readonly logger = new Logger(FallbackTranscriptionProvider.name);

  // `fallback` is undefined while WHISPER_URL is not set
  constructor(
    private readonly primary: TranscriptionProvider,
    private readonly fallback: TranscriptionProvider | undefined,
  ) {}

  async transcribe(recordingUrl: string): Promise<string> {
    try {
      return await this.primary.transcribe(recordingUrl);
    } catch (error) {
      // wrong credentials: Whisper would not fix them, and a silent switch
      // would hide the problem; a contract error or anything else is not an
      // outage either, so only plain "unavailable" gets through
      if (error instanceof TranscriberAuthError) throw error;
      if (!(error instanceof TranscriberUnavailableError) || !this.fallback) {
        throw error;
      }
      // the message holds an endpoint and a status, never the link
      this.logger.warn(`${error.message}: transcribing with whisper instead`);
      return this.fallback.transcribe(recordingUrl);
    }
  }
}
