import { randomBytes, randomUUID } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, ROLES, Role, SESSION_COOKIE } from '@qtech-ems/contracts';
import { createApp } from '../src/app.factory';
import { AppDbService } from '../src/app-db/app-db.service';
import {
  AlarmInstanceRepository,
  AlarmPickupInput,
  IncidentRepository,
} from '../src/app-db/alarm.repositories';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { MssqlAlarmRepositories } from '../src/app-db/mssql-alarm.repositories';
import { MssqlAppDb } from '../src/app-db/mssql-app-db';
import { PgAlarmRepositories } from '../src/app-db/pg-alarm.repositories';
import { hashToken } from '../src/auth/auth.service';
import type { AppConfig } from '../src/config';
import { createFixture } from './db-fixture';
import { createMssqlFixture } from './mssql-fixture';

/**
 * L5.2b: `GET /incidents/:id/alarms`. The repository query (`incidentId` in the alarm list filter) runs on
 * PostgreSQL always and on SQL Server when MSSQL_TEST_URL is set (REQUIRE_MSSQL=1, api-ci job app-mssql, turns a
 * missing URL into a failure). The HTTP route runs on PostgreSQL: the API itself does not run on SQL Server yet.
 */
const pgAdminDsn = process.env.DATABASE_URL;
if (!pgAdminDsn) throw new Error('DATABASE_URL must be set for e2e tests');
const mssqlAdminDsn = process.env.MSSQL_TEST_URL;
if (!mssqlAdminDsn && process.env.REQUIRE_MSSQL === '1') {
  throw new Error('REQUIRE_MSSQL=1 but MSSQL_TEST_URL is not set');
}

const NO_ID = '00000000-0000-4000-8000-000000000000';
const NOW = Date.now();
const at = (min: number) => new Date(NOW - min * 60_000);
const pick = (device: string, min: number): AlarmPickupInput => ({
  siteId: 's1',
  ruleId: NO_ID,
  ruleRevision: 1,
  kind: 'threshold',
  level: 'hi',
  category: 'power_quality',
  deviceId: device,
  tagKey: 'v_an',
  priority: 'high',
  direction: 'high',
  unit: 'V',
  setpoint: 253,
  value: 260,
  at: at(min),
});

interface Seeded {
  instances: AlarmInstanceRepository;
  incidents: IncidentRepository;
  /** Incident with `inIds` (newest start first), another incident, and the ids that belong to neither. */
  inc: string;
  other: string;
  inIds: string[];
  otherIds: string[];
  /** Incident with no alarm. */
  empty: string;
  /** Re-arms the alarm that is last in started order (its last pick-up becomes the newest). */
  rearmOldest: () => Promise<void>;
}

async function seed(
  instances: AlarmInstanceRepository,
  incidents: IncidentRepository,
): Promise<Seeded> {
  const mk = async (device: string, min: number) =>
    (await instances.pickup(pick(device, min))).alarm.id;
  const newest = await mk('d-a', 10);
  const middle = await mk('d-b', 20);
  const oldest = await mk('d-c', 30);
  const foreign = await mk('d-d', 5);
  await mk('d-e', 1); // in no incident
  const create = (title: string) =>
    incidents.create({
      siteId: 's1',
      signature: title,
      category: 'power_quality',
      title,
      startedAt: at(40),
      maxPriority: 'high',
    });
  const inc = (await create('mine')).id;
  const other = (await create('other')).id;
  for (const id of [oldest, newest, middle]) await incidents.attach(inc, id);
  await incidents.attach(other, foreign);
  const empty = (await create('empty')).id;
  // the newest is cleared and the middle one is shelved: both still belong to the incident and are listed
  await instances.dropout(newest, at(2), 260);
  await instances.shelve(middle, {
    until: new Date(NOW + 3_600_000),
    by: 'op',
    note: 'n',
    actorId: null,
    at: at(1),
  });
  return {
    empty,
    rearmOldest: async () => {
      await instances.pickup({ ...pick('d-c', 0), at: new Date() });
    },
    instances,
    incidents,
    inc,
    other,
    inIds: [newest, middle, oldest],
    otherIds: [foreign],
  };
}

const engines = [
  {
    name: 'postgres',
    setup: async () => {
      const fx = await createFixture(pgAdminDsn);
      const db = new AppDbService({ databaseUrl: fx.dsn } as AppConfig);
      const a = new PgAlarmRepositories(db);
      return {
        ...a,
        teardown: async () => {
          await db.onModuleDestroy();
          await fx.drop();
        },
      };
    },
  },
  ...(mssqlAdminDsn
    ? [
        {
          name: 'mssql',
          setup: async () => {
            const fx = await createMssqlFixture(mssqlAdminDsn);
            const db = new MssqlAppDb(fx.dsn);
            const a = new MssqlAlarmRepositories(db);
            return {
              ...a,
              teardown: async () => {
                await db.onModuleDestroy();
                await fx.drop();
              },
            };
          },
        },
      ]
    : []),
];

describe.each(engines)('incident alarms, repository query: $name', ({ name, setup }) => {
  let teardown: () => Promise<void>;
  let s: Seeded;

  beforeAll(async () => {
    const r = await setup();
    teardown = r.teardown;
    s = await seed(r.instances, r.incidents);
  });
  afterAll(async () => {
    await teardown?.();
  });

  it('reports the dialect it ran on', () => {
    // The app-mssql job log must show this line for `mssql`.
    console.log(`incidents-alarms.e2e-spec ran on dialect ${name}`);
    expect(['postgres', 'mssql']).toContain(name);
  });

  it('lists only the alarms of the incident, newest pick-up first, and pages by keyset', async () => {
    const f = { view: 'all' as const, shelved: 'include' as const, incidentId: s.inc };
    const all = await s.instances.list('s1', { ...f, limit: 10 });
    expect(all.items.map((a) => a.id)).toEqual(s.inIds);
    expect(all.next).toBeNull();

    const p1 = await s.instances.list('s1', { ...f, limit: 2 });
    expect(p1.items.map((a) => a.id)).toEqual(s.inIds.slice(0, 2));
    expect(p1.next).not.toBeNull();
    const p2 = await s.instances.list('s1', { ...f, limit: 2, after: p1.next! });
    expect(p2.items.map((a) => a.id)).toEqual(s.inIds.slice(2));
    expect(p2.next).toBeNull();
  });

  it('lists a cleared and a shelved alarm of the incident too', async () => {
    const f = { view: 'all' as const, shelved: 'include' as const, incidentId: s.inc };
    const all = await s.instances.list('s1', { ...f, limit: 10 });
    expect(all.items.map((a) => a.state)).toEqual(['cleared', 'active', 'active']);
    expect(all.items[1]!.shelvedUntil).not.toBeNull();
  });

  it('an incident with no alarm lists none', async () => {
    const none = await s.instances.list('s1', {
      view: 'all',
      shelved: 'include',
      incidentId: s.empty,
    });
    expect(none.items).toEqual([]);
  });

  it('another incident and an unknown incident give their own alarms and none', async () => {
    const f = { view: 'all' as const, shelved: 'include' as const };
    const o = await s.instances.list('s1', { ...f, incidentId: s.other });
    expect(o.items.map((a) => a.id)).toEqual(s.otherIds);
    const none = await s.instances.list('s1', { ...f, incidentId: NO_ID });
    expect(none.items).toEqual([]);
  });

  it('started-order paging survives a re-arm between two pages (no repeat, no skip)', async () => {
    const f = {
      view: 'all' as const,
      shelved: 'include' as const,
      incidentId: s.inc,
      startedOrder: true,
      limit: 2,
    };
    const p1 = await s.instances.list('s1', f);
    expect(p1.items.map((a) => a.id)).toEqual(s.inIds.slice(0, 2));
    await s.rearmOldest(); // its last pick-up is now the newest; its start has not moved
    const p2 = await s.instances.list('s1', { ...f, after: p1.next! });
    expect(p2.items.map((a) => a.id)).toEqual(s.inIds.slice(2));
    expect(p2.next).toBeNull();
  });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

describe('GET /incidents/:id/alarms (postgres)', () => {
  let app: NestFastifyApplication;
  let drop: () => Promise<void>;
  let s: Seeded;
  const tokens = new Map<string, string>();

  const get = async (who: string, url: string) => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1${url}`,
      headers: { [CSRF_HEADER]: CSRF_VALUE, cookie: `${SESSION_COOKIE}=${tokens.get(who)}` },
    });
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as Body };
  };

  beforeAll(async () => {
    const fx = await createFixture(pgAdminDsn as string);
    drop = () => fx.drop();
    app = await createApp({
      databaseUrl: fx.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
      alarmEvalMs: 0,
    });
    const users = app.get(UserRepository);
    const sessions = app.get(SessionRepository);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    for (const role of ROLES as readonly Role[]) {
      const u = await users.create({
        username: `u-${role}`,
        displayName: `u-${role}`,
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
      tokens.set(`u-${role}`, token);
    }
    s = await seed(app.get(AlarmInstanceRepository), app.get(IncidentRepository));
  });
  afterAll(async () => {
    await app?.close();
    await drop?.();
  });

  it('creating an incident with an id that exists is a no-op, so a retried write is safe (D-3)', async () => {
    const repo = app.get(IncidentRepository);
    const id = randomUUID();
    const input = {
      id,
      siteId: 's1',
      signature: 'retry',
      category: 'power_quality' as const,
      title: 'retry',
      startedAt: new Date(),
      maxPriority: 'high' as const,
    };
    const first = await repo.create(input);
    const again = await repo.create(input);
    expect(again.id).toBe(first.id);
  });

  it('a viewer gets the alarms of the incident (200), newest pick-up first, as alarm DTOs', async () => {
    const r = await get('u-viewer', `/incidents/${s.inc}/alarms`);
    expect(r.status).toBe(200);
    expect(r.body.items.map((a: Body) => a.id)).toEqual(s.inIds);
    expect(r.body.nextCursor).toBeNull();
    expect(r.body.items[0]).toMatchObject({ incidentId: s.inc, deviceId: 'd-a' });
  });

  it('an engineer gets 200 too, with the cleared and the shelved alarm listed', async () => {
    const r = await get('u-engineer', `/incidents/${s.inc}/alarms`);
    expect(r.status).toBe(200);
    expect(r.body.items.map((a: Body) => a.id)).toEqual(s.inIds);
    // the running alarm engine may also clear the rule-less test alarms, so only these two are asserted
    expect(r.body.items[0].state).toBe('cleared');
    expect(r.body.items[1].shelvedUntil).not.toBeNull();
  });

  it('an incident with no alarm is 200 with no items', async () => {
    const r = await get('u-viewer', `/incidents/${s.empty}/alarms`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ items: [], nextCursor: null });
  });

  it('a cursor of the alarm list is 400 on this route, and the other way round', async () => {
    // the alarm list's cursor: base64url of `<last pick-up as ISO>|<alarm id>`
    const listCursor = Buffer.from(`${new Date().toISOString()}|${s.inIds[0]}`).toString(
      'base64url',
    );
    const r = await get('u-viewer', `/incidents/${s.inc}/alarms?cursor=${listCursor}`);
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('invalid cursor');
    const mine = await get('u-viewer', `/incidents/${s.inc}/alarms?limit=1`);
    const back = await get(
      'u-viewer',
      `/alarms?siteId=s1&view=all&cursor=${encodeURIComponent(mine.body.nextCursor)}`,
    );
    expect(back.status).toBe(400);
  });

  it('a repeated cursor is 400', async () => {
    expect((await get('u-viewer', `/incidents/${s.inc}/alarms?cursor=a&cursor=b`)).status).toBe(
      400,
    );
  });

  it('pages with the alarm cursor; a malformed cursor or limit is 400', async () => {
    const p1 = await get('u-viewer', `/incidents/${s.inc}/alarms?limit=2`);
    expect(p1.body.items.map((a: Body) => a.id)).toEqual(s.inIds.slice(0, 2));
    expect(typeof p1.body.nextCursor).toBe('string');
    const p2 = await get(
      'u-viewer',
      `/incidents/${s.inc}/alarms?limit=2&cursor=${encodeURIComponent(p1.body.nextCursor)}`,
    );
    expect(p2.body.items.map((a: Body) => a.id)).toEqual(s.inIds.slice(2));
    expect(p2.body.nextCursor).toBeNull();
    expect((await get('u-viewer', `/incidents/${s.inc}/alarms?cursor=zzz`)).status).toBe(400);
    expect((await get('u-viewer', `/incidents/${s.inc}/alarms?limit=0`)).status).toBe(400);
    expect((await get('u-viewer', `/incidents/${s.inc}/alarms?limit=201`)).status).toBe(400);
  });

  it('an unknown or malformed incident id is 404', async () => {
    // the message tells the route's own 404 from the router's "Cannot GET" (so the test fails on main)
    const unknown = randomUUID();
    const r = await get('u-viewer', `/incidents/${unknown}/alarms`);
    expect(r.status).toBe(404);
    expect(r.body.message).toBe(`incident "${unknown}" not found`);
    const bad = await get('u-viewer', '/incidents/not-a-uuid/alarms');
    expect(bad.status).toBe(404);
    expect(bad.body.message).not.toContain('Cannot GET');
  });

  it('paging with limit=2 across a re-armed alarm gives no repeat and no skip', async () => {
    const p1 = await get('u-viewer', `/incidents/${s.inc}/alarms?limit=2`);
    expect(p1.body.items.map((a: Body) => a.id)).toEqual(s.inIds.slice(0, 2));
    // a re-arm moves last_pickup_at only; done in SQL so a running alarm engine cannot change the outcome
    await app
      .get(AppDbService)
      .execute(`UPDATE alarm SET last_pickup_at = now() WHERE id = $1`, [s.inIds[2]]);
    const p2 = await get(
      'u-viewer',
      `/incidents/${s.inc}/alarms?limit=2&cursor=${encodeURIComponent(p1.body.nextCursor)}`,
    );
    expect(p2.body.items.map((a: Body) => a.id)).toEqual(s.inIds.slice(2));
    expect(p2.body.nextCursor).toBeNull();
  });

  it('without a session it is 401', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/incidents/${s.inc}/alarms` });
    expect(res.statusCode).toBe(401);
  });
});
