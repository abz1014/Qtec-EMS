import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

describe('app auth guard e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  it('guard: AUTH=on denies non-public routes, /health stays public', async () => {
    const on = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'on' },
      false,
    );
    await on.init();
    await on.getHttpAdapter().getInstance().ready();
    try {
      expect((await on.inject({ method: 'GET', url: '/api/v1/devices' })).statusCode).toBe(401);
      expect((await on.inject({ method: 'GET', url: '/api/v1/health' })).statusCode).toBe(200);
    } finally {
      await on.close();
    }
  });
});
