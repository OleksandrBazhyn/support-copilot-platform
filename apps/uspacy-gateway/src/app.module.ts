import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { AuthModule } from './auth/auth.module.js';
import { CompaniesModule } from './companies/companies.module.js';
import { CrmModule } from './crm/crm.module.js';
import { DealsModule } from './deals/deals.module.js';
import { validateEnv } from './config/env.validation.js';
import { GatewayExceptionFilter } from './errors/gateway-exception.filter.js';
import { HealthModule } from './health/health.module.js';
import { TranscribeModule } from './transcribe/transcribe.module.js';
import { UspacyModule } from './uspacy/uspacy.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    AuthModule,
    UspacyModule,
    TranscribeModule,
    CompaniesModule,
    DealsModule,
    CrmModule,
    HealthModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: GatewayExceptionFilter }],
})
export class AppModule {}
