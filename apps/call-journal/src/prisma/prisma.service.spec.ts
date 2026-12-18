import { dirname, join } from 'node:path';
import { Global, Injectable, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import {
  createTestDatabase,
  type TestDatabase,
} from '../../test/support/test-database.js';
import type { Env } from '../config/env.validation.js';
import { PrismaModule } from './prisma.module.js';
import { PrismaService } from './prisma.service.js';

const createService = (dbPath: string) =>
  new PrismaService({ get: () => dbPath } as unknown as ConfigService<
    Env,
    true
  >);

describe('PrismaService', () => {
  let db: TestDatabase;
  let dir: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    dir = dirname(db.file);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.cleanup();
  });

  it('takes the database path from ConfigService', () => {
    const get = vi.fn(() => join(dir, 'test.sqlite'));

    new PrismaService({ get } as unknown as ConfigService<Env, true>);

    expect(get).toHaveBeenCalledWith('DB_PATH', { infer: true });
  });

  it('connects to a SQLite file and runs a query', async () => {
    const service = createService(join(dir, 'test.sqlite'));

    await service.onModuleInit();
    const rows = await service.$queryRaw<
      { x: number | bigint }[]
    >`SELECT 1 AS x`;
    await service.onModuleDestroy();

    expect(Number(rows[0]?.x)).toBe(1);
  });

  it('fails on init when the database directory does not exist', async () => {
    const service = createService(join(dir, 'missing', 'test.sqlite'));

    await expect(service.onModuleInit()).rejects.toThrow();
    await service.$disconnect();
  });

  it('disconnects on destroy', async () => {
    const service = createService(join(dir, 'test.sqlite'));
    const disconnect = vi.spyOn(service, '$disconnect').mockResolvedValue();

    await service.onModuleDestroy();

    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});

describe('PrismaModule', () => {
  // opening happens in onModuleInit, which these tests never reach
  const get = vi.fn(() => ':memory:');

  @Global()
  @Module({
    providers: [{ provide: ConfigService, useValue: { get } }],
    exports: [ConfigService],
  })
  class FakeConfigModule {}

  @Injectable()
  class Consumer {
    constructor(readonly prisma: PrismaService) {}
  }

  // Deliberately does not import PrismaModule: it must be global.
  @Module({ providers: [Consumer] })
  class FeatureModule {}

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('makes PrismaService injectable in any module', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [FakeConfigModule, PrismaModule, FeatureModule],
    }).compile();

    const consumer = moduleRef.get(Consumer, { strict: false });

    expect(consumer.prisma).toBe(
      moduleRef.get(PrismaService, { strict: false }),
    );
  });

  it('disconnects when the application closes', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [FakeConfigModule, PrismaModule],
    }).compile();
    const service = moduleRef.get(PrismaService, { strict: false });
    vi.spyOn(service, 'onModuleInit').mockResolvedValue();
    const disconnect = vi.spyOn(service, '$disconnect').mockResolvedValue();
    await moduleRef.init();

    await moduleRef.close();

    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
