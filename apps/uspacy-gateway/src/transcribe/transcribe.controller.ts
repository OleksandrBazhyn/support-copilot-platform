import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { TranscribeService } from './transcribe.service.js';

@Controller('transcribe')
export class TranscribeController {
  constructor(private readonly transcribeService: TranscribeService) {}

  // `unknown`: the body is not trusted, the service checks the link
  @Post()
  @HttpCode(200)
  async transcribe(
    @Body('audio_url') audioUrl: unknown,
  ): Promise<{ transcript: string }> {
    return { transcript: await this.transcribeService.transcribe(audioUrl) };
  }
}
