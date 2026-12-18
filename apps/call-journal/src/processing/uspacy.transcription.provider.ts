import { Injectable, Logger } from '@nestjs/common';
import {
  UspacyAuthError,
  UspacyClient,
  UspacyContractError,
  UspacyUnavailableError,
  transcribeEndpoint,
} from '@support-copilot/uspacy-client';
import {
  ProcessingError,
  TranscriberAuthError,
  TranscriberUnavailableError,
} from './processing.errors.js';
import type { TranscriptionProvider } from './transcription.provider.js';

@Injectable()
export class UspacyTranscriptionProvider implements TranscriptionProvider {
  private readonly logger = new Logger(UspacyTranscriptionProvider.name);

  // undefined only when processing is off, and then nothing calls transcribe
  constructor(private readonly uspacy: UspacyClient | undefined) {}

  // Uspacy downloads the recording itself; the text is returned as it came
  // (D-13), and an empty one is a result too (D-23)
  async transcribe(recordingUrl: string): Promise<string> {
    if (!this.uspacy) throw new ProcessingError('uspacy is not configured');
    try {
      const { transcript } = await this.uspacy.call(transcribeEndpoint, {
        audio_url: recordingUrl,
      });
      return transcript;
    } catch (error) {
      // the client's messages hold the endpoint and a status, never the link,
      // a token or the answer, so they are safe to store and to log
      if (error instanceof UspacyUnavailableError) {
        throw new TranscriberUnavailableError(error.message);
      }
      if (error instanceof UspacyAuthError) {
        // not the call's fault: it waits without using an attempt (D-11)
        this.logger.warn(
          'uspacy rejected the credentials: check USPACY_EMAIL and USPACY_PASSWORD',
        );
        throw new TranscriberAuthError(error.message);
      }
      if (error instanceof UspacyContractError) {
        throw new ProcessingError(error.message);
      }
      // anything else may quote data
      throw new ProcessingError('uspacy: unexpected error');
    }
  }
}
