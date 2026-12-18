import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  UspacyClient,
  type UspacyClientOptions,
} from '@support-copilot/uspacy-client';
import type { Env } from '../config/env.validation.js';

export const uspacyClientOptions = (
  config: ConfigService<Env, true>,
): UspacyClientOptions => ({
  baseUrl: `https://${config.get('USPACY_DOMAIN', { infer: true })}`,
  email: config.get('USPACY_EMAIL', { infer: true }),
  password: config.get('USPACY_PASSWORD', { infer: true }),
});

const createUspacyClient = (config: ConfigService<Env, true>) =>
  new UspacyClient(uspacyClientOptions(config));

// One client for the whole gateway, so one Uspacy session (D-48): concurrent
// requests share a single sign-in. Provided under the class itself, so a test
// can replace it with a client that talks to a fake Uspacy.
@Module({
  providers: [
    {
      provide: UspacyClient,
      inject: [ConfigService],
      useFactory: createUspacyClient,
    },
  ],
  exports: [UspacyClient],
})
export class UspacyModule {}
