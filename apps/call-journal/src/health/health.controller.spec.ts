import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PrismaService } from '../prisma/prisma.service.js';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

// the HTTP side only: the checks themselves are in health.service.spec.ts
describe('HealthController', () => {
  const query = vi.fn();
  // nothing listens on port 1
  let whisperUrl: string | undefined;
  let app: INestApplication;

  beforeEach(async () => {
    query.mockReset().mockResolvedValue([{ 1: 1 }]);
    whisperUrl = undefined;
    const module = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        HealthService,
        { provide: PrismaService, useValue: { $queryRaw: query } },
        { provide: ConfigService, useValue: { get: () => whisperUrl } },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterEach(() => app.close());

  it('answers 200 with the report', async () => {
    await request(app.getHttpServer())
      .get('/health')
      .expect(200, { status: 'ok', db: 'up', whisper: 'disabled' });
  });

  it('answers 200 when only Whisper is down', async () => {
    whisperUrl = 'http://127.0.0.1:1';

    await request(app.getHttpServer())
      .get('/health')
      .expect(200, { status: 'ok', db: 'up', whisper: 'down' });
  });

  it('answers 503 with the same body when the database is down', async () => {
    query.mockRejectedValue(new Error('x'));

    await request(app.getHttpServer())
      .get('/health')
      .expect(503, { status: 'error', db: 'down', whisper: 'disabled' });
  });
});
