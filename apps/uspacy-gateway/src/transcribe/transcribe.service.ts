import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  transcribeEndpoint,
  UspacyClient,
} from '@support-copilot/uspacy-client';
import type { Env } from '../config/env.validation.js';
import { checkAudioUrl } from './audio-url.js';

@Injectable()
export class TranscribeService {
  private readonly allowedHosts: readonly string[];

  constructor(
    private readonly uspacy: UspacyClient,
    config: ConfigService<Env, true>,
  ) {
    this.allowedHosts = config.get('ALLOWED_AUDIO_HOSTS', { infer: true });
  }

  /**
   * Uspacy gets the link in the form that was checked, not the string that
   * came in: a link must not be read one way here and another way there.
   *
   * The text as Uspacy returned it: HTML, untouched (D-13). Rejects a link
   * that points anywhere else before Uspacy is called at all.
   */
  async transcribe(audioUrl: unknown): Promise<string> {
    const url = checkAudioUrl(audioUrl, this.allowedHosts);
    const { transcript } = await this.uspacy.call(transcribeEndpoint, {
      audio_url: url,
    });
    return transcript;
  }
}
