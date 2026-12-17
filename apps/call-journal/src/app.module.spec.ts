import { Test } from '@nestjs/testing';

describe('AppModule env validation', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('does not start with an invalid environment', async () => {
    vi.stubEnv('DB_PATH', ':memory:');
    vi.stubEnv('NODE_ENV', 'devlopment');

    const start = async () => {
      // imported here because ConfigModule.forRoot() runs at import time
      const { AppModule } = await import('./app.module.js');
      await Test.createTestingModule({ imports: [AppModule] }).compile();
    };

    await expect(start()).rejects.toThrow(/NODE_ENV/);
  });
});
