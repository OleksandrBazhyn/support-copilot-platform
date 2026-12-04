import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { type Env, validateEnv } from './config/env.validation.js';
import { CallsModule } from './calls/calls.module.js';
import { RequestsModule } from './requests/requests.module.js';
import { entities } from './database/entities.js';
import { migrations } from './database/migrations.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        type: 'better-sqlite3',
        database: config.get('DB_PATH', { infer: true }),
        entities,
        synchronize: false,
        migrationsRun: true,
        migrations,
      }),
    }),
    CallsModule,
    RequestsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
