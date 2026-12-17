import { Injectable } from '@nestjs/common';
import { ProcessingError } from './processing.errors.js';

const ALLOWED_HOST = 'api.unitalk.cloud';
const MAX_BYTES = 50 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

@Injectable()
export class RecordingDownloader {
  // The recording is held in memory only, never written to disk.
  async download(link: unknown): Promise<Buffer> {
    const url = typeof link === 'string' ? URL.parse(link) : null;
    if (!url) throw new ProcessingError('no recording link');
    // the link comes from outside: it must not make us call other hosts
    if (url.protocol !== 'https:' || url.host !== ALLOWED_HOST) {
      throw new ProcessingError('recording link points to an unexpected host');
    }

    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok || !response.body) {
      throw new ProcessingError(`recording download: HTTP ${response.status}`);
    }

    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_BYTES) throw new ProcessingError('recording is too large');
      chunks.push(chunk);
    }
    if (!size) throw new ProcessingError('recording is empty');
    return Buffer.concat(chunks);
  }
}
