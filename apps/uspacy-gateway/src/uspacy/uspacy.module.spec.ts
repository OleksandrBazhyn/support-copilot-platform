import { Injectable, Module } from '@nestjs/common';
import { ConfigModule, type ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { UspacyClient } from '@support-copilot/uspacy-client';
import type { Env } from '../config/env.validation.js';
import { UspacyModule, uspacyClientOptions } from './uspacy.module.js';

const settings = {
  USPACY_DOMAIN: 'company.example.test',
  USPACY_EMAIL: 'gateway@example.test',
  USPACY_PASSWORD: 'fixture-password',
};

describe('uspacyClientOptions', () => {
  it('points the client at the https host of the company', () => {
    const config = {
      get: (name: keyof typeof settings) => settings[name],
    } as unknown as ConfigService<Env, true>;

    expect(uspacyClientOptions(config)).toEqual({
      baseUrl: 'https://company.example.test',
      email: 'gateway@example.test',
      password: 'fixture-password',
    });
  });
});

// stands for any other module of the gateway that needs the client
@Injectable()
class Consumer {
  constructor(readonly client: UspacyClient) {}
}

@Module({ imports: [UspacyModule], providers: [Consumer] })
class FirstConsumerModule {}

@Module({ imports: [UspacyModule], providers: [Consumer] })
class SecondConsumerModule {}

describe('UspacyModule', () => {
  it('gives modules that import it the same client: one Uspacy session', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          ignoreEnvVars: true,
          load: [() => settings],
        }),
        FirstConsumerModule,
        SecondConsumerModule,
      ],
    }).compile();

    const first = moduleRef.select(FirstConsumerModule).get(Consumer);
    const second = moduleRef.select(SecondConsumerModule).get(Consumer);

    expect(first.client).toBeInstanceOf(UspacyClient);
    expect(second.client).toBe(first.client);
  });
});
