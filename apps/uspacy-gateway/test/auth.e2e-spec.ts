import { Controller, Get, type INestApplication, Req } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { FIXTURE_KEYS } from './support/fixture-keys.js';
import type { AuthenticatedRequest } from '../src/auth/api-key.guard.js';

// a stand-in for a real route: it only shows who the guard let in
@Controller('probe')
class ProbeController {
  @Get()
  probe(@Req() req: AuthenticatedRequest) {
    return { consumer: req.consumer };
  }
}

describe('API key guard on the whole app (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [ProbeController],
    }).compile();
    app = moduleRef.createNestApplication();
    // listening once for every test: no test depends on running before another
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
  });

  it('rejects a request without a key', async () => {
    const response = await request(app.getHttpServer()).get('/probe');

    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: 'unauthorized' });
  });

  it('rejects an unknown key', async () => {
    const response = await request(app.getHttpServer())
      .get('/probe')
      .set('x-api-key', 'x'.repeat(8) + FIXTURE_KEYS.n8n.slice(8));

    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: 'unauthorized' });
  });

  it('rejects the key header sent twice, even with a real key in it', async () => {
    const { port } = app.getHttpServer().address() as AddressInfo;

    // raw http: two header lines, exactly as a client could send them
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = httpRequest(
        {
          port,
          host: '127.0.0.1',
          path: '/probe',
          headers: {
            'x-api-key': [FIXTURE_KEYS['call-journal'], FIXTURE_KEYS.n8n],
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on('error', reject);
      req.end();
    });

    expect(status).toBe(401);
  });

  it('answers 404, not 401, on a path that has no handler', async () => {
    const response = await request(app.getHttpServer()).get('/nothing-here');

    expect(response.status).toBe(404);
  });

  it('lets a real key in and tells the handler who it is', async () => {
    const response = await request(app.getHttpServer())
      .get('/probe')
      .set('x-api-key', FIXTURE_KEYS.n8n);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ consumer: 'n8n' });
  });
});
