import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from './config/env.validation.js';
import { CallsModule } from './calls/calls.module.js';
import { WebhookModule } from './webhook/webhook.module.js';
import { ScheduleModule } from '@nestjs/schedule';
import { ProcessingModule } from './processing/processing.module.js';
import { BackupModule } from './backup/backup.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { HealthModule } from './health/health.module.js';
import { TicketsModule } from './tickets/tickets.module.js';
import { EventsModule } from './events/events.module.js';
import { StatsModule } from './stats/stats.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    CallsModule,
    WebhookModule,
    ScheduleModule.forRoot(),
    ProcessingModule,
    PrismaModule,
    BackupModule,
    HealthModule,
    TicketsModule,
    StatsModule,
    EventsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
