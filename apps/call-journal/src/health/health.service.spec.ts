import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { HealthService } from './health.service.js';

describe('HealthService', () => {
  const query = vi.fn();
  let server: Server;
  let whisperUrl: string | undefined;
  let whisperStatus = 200;

  const service = () =>
    new HealthService(
      { $queryRaw: query } as unknown as PrismaService,
      { get: () => whisperUrl } as unknown as ConfigService<Env, true>,
    );

  beforeEach(async () => {
    query.mockReset().mockResolvedValue([{ 1: 1 }]);
    whisperStatus = 200;
    server = createServer((request, response) => {
      response.writeHead(request.url === '/health' ? whisperStatus : 404);
      response.end('{}');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    whisperUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    // closeAllConnections: fetch keeps the connection alive
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });

  it('is ok with Whisper disabled when WHISPER_URL is not set', async () => {
    whisperUrl = undefined;

    await expect(service().check()).resolves.toEqual({
      status: 'ok',
      db: 'up',
      whisper: 'disabled',
    });
  });

  it('reports Whisper up when it answers /health', async () => {
    await expect(service().check()).resolves.toEqual({
      status: 'ok',
      db: 'up',
      whisper: 'up',
    });
  });

  it('reports Whisper down on a bad status, status stays ok', async () => {
    whisperStatus = 500;

    await expect(service().check()).resolves.toEqual({
      status: 'ok',
      db: 'up',
      whisper: 'down',
    });
  });

  it('reports Whisper down when nothing is listening, status stays ok', async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));

    await expect(service().check()).resolves.toEqual({
      status: 'ok',
      db: 'up',
      whisper: 'down',
    });
  });

  it('is an error when the database does not answer', async () => {
    query.mockRejectedValue(new Error('SQLITE_BUSY: /data/secret.sqlite'));

    const report = await service().check();

    expect(report).toEqual({ status: 'error', db: 'down', whisper: 'up' });
    expect(JSON.stringify(report)).not.toContain('secret');
  });

  it('never puts the Whisper address into the report', async () => {
    expect(JSON.stringify(await service().check())).not.toContain('127.0.0.1');
  });
});
