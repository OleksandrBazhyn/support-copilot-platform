import {
  Body,
  Controller,
  HttpCode,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { WebhookService } from './webhook.service.js';
import { WebhookTokenGuard } from './webhook-token.guard.js';

@Controller('webhook/unitalk')
export class WebhookController {
  constructor(private readonly webhookService: WebhookService) {}

  @UseGuards(WebhookTokenGuard)
  @HttpCode(200)
  @Post(':token')
  async handleWebhook(
    @Body() body: unknown,
    @Query('event') queryEvent?: string,
  ) {
    // the "check" button in UniTalk settings sends ?event=CHECK
    if (queryEvent !== 'CHECK') {
      await this.webhookService.handle(body);
    }
    return { message: 'Webhook received' };
  }
}
