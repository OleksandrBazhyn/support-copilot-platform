import type { NestExpressApplication } from '@nestjs/platform-express';

// The only body is `{ "audio_url": "..." }`. Nest's default is 100 kb, parsed
// before the key is checked, so an unauthenticated caller could make us parse
// that much per request.
export const MAX_BODY = '8kb';

/**
 * What `main.ts` and the e2e tests share. Create the app with
 * `{ bodyParser: false }`: this registers the JSON parser with the limit.
 */
export const configureApp = (app: NestExpressApplication): void => {
  app.useBodyParser('json', { limit: MAX_BODY });
};
