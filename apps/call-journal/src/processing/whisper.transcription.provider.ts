import { request } from 'node:http';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import type { Env } from '../config/env.validation.js';
import {
  ProcessingError,
  TranscriberUnavailableError,
} from './processing.errors.js';
import { RecordingDownloader } from './recording.downloader.js';
import type { TranscriptionProvider } from './transcription.provider.js';

// on this CPU transcription takes about as long as the call itself
const TIMEOUT_MS = 60 * 60 * 1000;
const UNAVAILABLE = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'];
const responseSchema = z.object({ text: z.string() });

@Injectable()
export class WhisperTranscriptionProvider implements TranscriptionProvider {
  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly recordings: RecordingDownloader,
  ) {}

  // Whisper takes the audio itself, unlike Uspacy, which fetches the link
  async transcribe(recordingUrl: string): Promise<string> {
    return this.send(await this.recordings.download(recordingUrl));
  }

  // node:http, not fetch: fetch gives up after 5 minutes without headers
  private send(audio: Buffer): Promise<string> {
    const url = new URL(
      '/transcribe',
      this.config.get('WHISPER_URL', { infer: true }),
    );

    return new Promise((resolve, reject) => {
      const call = request(
        url,
        {
          method: 'POST',
          headers: { 'content-length': audio.length },
          timeout: TIMEOUT_MS,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () => {
            if (response.statusCode !== 200) {
              const status = response.statusCode;
              return reject(new ProcessingError(`whisper: HTTP ${status}`));
            }
            try {
              const body: unknown = JSON.parse(
                Buffer.concat(chunks).toString(),
              );
              resolve(responseSchema.parse(body).text);
            } catch {
              // a parser message may quote the text
              reject(new ProcessingError('whisper: invalid response'));
            }
          });
        },
      );
      call.on('timeout', () =>
        call.destroy(new ProcessingError('whisper: timeout')),
      );
      call.on('error', (error: NodeJS.ErrnoException) => {
        if (error instanceof ProcessingError) return reject(error);
        const code = error.code ?? 'unknown';
        reject(
          UNAVAILABLE.includes(code)
            ? new TranscriberUnavailableError(`whisper unavailable (${code})`)
            : new ProcessingError(`whisper: ${code}`),
        );
      });
      call.end(audio);
    });
  }
}
