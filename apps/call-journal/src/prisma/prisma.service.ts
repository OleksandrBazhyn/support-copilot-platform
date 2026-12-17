import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';
import type { Env } from '../config/env.validation.js';
import { PrismaClient } from '../generated/prisma/client.js';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor(config: ConfigService<Env, true>) {
    // the adapter wants a URL, DB_PATH is a plain path
    const url = `file:${config.get('DB_PATH', { infer: true })}`;
    super({ adapter: new PrismaBetterSqlite3({ url }) });
  }

  // $connect() already opens the file, so a bad DB_PATH stops the startup;
  // the query only confirms that the connection is usable
  async onModuleInit(): Promise<void> {
    await this.$connect();
    await this.$queryRaw`SELECT 1`;
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
