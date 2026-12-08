import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, ROLES, Role, SESSION_COOKIE } from '@qtech-ems/contracts';
import type { TopologyDto } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const CSRF = { [CSRF_HEADER]: CSRF_VALUE };

describe('topology e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  const tokens = new Map<string, string>();

  const call = async (who: Role | null, url: string) => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1${url}`,
      headers: { ...CSRF, ...(who ? { cookie: `${SESSION_COOKIE}=${tokens.get(who)}` } : {}) },
    });
    return {
      status: res.statusCode,
      body: (res.body ? JSON.parse(res.body) : null) as TopologyDto,
    };
  };

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      // Fixture devices: mtr-10 (enabled), mtr-11 (retired), empty-1 (enabled), all on connection tcp1.
      await c.query(
        `INSERT INTO config_revision (site_id, sha256, spec) VALUES ('s1', 'abc', $1::jsonb)`,
        [
          JSON.stringify({
            Site: { ID: 's1' },
            connections: [
              { id: 'tcp1', type: 'modbus_tcp', host: '10.9.8.7', port: 502 },
              { id: 'rtu9', type: 'modbus_rtu', serial_port: 'COM7', baud: 19200 },
            ],
            database: { password_env: 'TOPO_SECRET' },
          }),
        ],
      );
      await c.query(
        `INSERT INTO sample (time, tag_id, value, quality)
           SELECT now(), id, 1, 0 FROM tag WHERE device_id = 'mtr-10' AND key = 'p_total'`,
      );
    } finally {
      await c.end();
    }
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
    });
    const users = app.get(UserRepository);
    const sessions = app.get(SessionRepository);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    for (const role of ROLES) {
      const u = await users.create({
        username: `u-${role}`,
        displayName: role,
        role,
        passwordHash: '!',
      });
      const token = randomBytes(32).toString('base64url');
      await sessions.create({
        tokenHash: hashToken(token),
        userId: u.id,
        expiresAt: new Date(Date.now() + 3_600_000),
        ip: null,
        userAgent: null,
      });
      tokens.set(role, token);
    }
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  it('requires a session', async () => {
    expect((await call(null, '/topology')).status).toBe(401);
  });

  it('rejects a bad siteId and 404s an unknown site', async () => {
    expect((await call('viewer', '/topology?siteId=a%20b')).status).toBe(400);
    expect((await call('viewer', '/topology?siteId=nope')).status).toBe(404);
  });

  it('engineer: connections from the config revision, retired devices excluded', async () => {
    const r = await call('engineer', '/topology?siteId=s1');
    expect(r.status).toBe(200);
    expect(r.body.source).toBe('config');
    expect(r.body.collector.configAppliedAt).not.toBeNull();
    expect(r.body.connections.map((c) => c.id)).toEqual(['rtu9', 'tcp1']);
    const tcp = r.body.connections.find((c) => c.id === 'tcp1')!;
    expect(tcp).toMatchObject({
      type: 'modbus_tcp',
      endpoint: { host: '10.9.8.7', port: 502 },
      online: true,
    });
    expect(tcp.devices.map((d) => d.id)).toEqual(['mtr-10', 'empty-1']);
    expect(tcp.devices[0]).toMatchObject({ online: true, worstQuality: 'good', activeAlarms: 0 });
    expect(tcp.devices[1]).toMatchObject({ online: false, lastSeen: null, worstQuality: null });
    expect(r.body.connections.find((c) => c.id === 'rtu9')!).toMatchObject({
      type: 'modbus_rtu',
      endpoint: { serialPort: 'COM7', baud: 19200 },
      devices: [],
    });
    expect(JSON.stringify(r.body)).not.toMatch(/TOPO_SECRET|password/i);
  });

  it.each(['viewer', 'operator'] as const)('%s sees no host or serial port', async (role) => {
    const r = await call(role, '/topology');
    expect(r.status).toBe(200);
    expect(r.body.connections.every((c) => c.endpoint === null)).toBe(true);
    expect(JSON.stringify(r.body)).not.toMatch(/10\.9\.8\.7|COM7/);
  });

  it('admin sees the endpoint', async () => {
    const r = await call('admin', '/topology');
    expect(r.body.connections.find((c) => c.id === 'tcp1')!.endpoint).toMatchObject({
      host: '10.9.8.7',
    });
  });
});
