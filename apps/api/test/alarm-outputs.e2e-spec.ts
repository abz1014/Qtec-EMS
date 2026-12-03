import { createServer, Server, ServerResponse } from 'node:http';
import { createServer as createTcp, AddressInfo, Server as TcpServer } from 'node:net';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { AlarmOutputService } from '../src/alarm-outputs/alarm-outputs.service';
import { AlarmsService } from '../src/alarms/alarms.service';
import { LiveRelayService } from '../src/live/live-relay.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const sse = (event: string, body: unknown) => `event: ${event}\ndata: ${JSON.stringify(body)}\n\n`;
const dev = (online: boolean, tags: Record<string, number>) => ({
  online,
  tags: Object.fromEntries(
    Object.entries(tags).map(([k, v]) => [k, { value: v, quality: 'good', time: 'T' }]),
  ),
});
const GOOD = { v_an: 230, v_bn: 230, v_cn: 230, freq: 50, pf_total: 0.95, p_total: 100_000 };
const until = async (cond: () => boolean | Promise<boolean>, ms = 4000) => {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('alarm outputs e2e (fake in-process Modbus device only)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let offApp: NestFastifyApplication;
  let collector: Server;
  const upstream: ServerResponse[] = [];
  let modbus: TcpServer;
  let mbPort: number;
  const coils = new Map<number, number>();
  const writes: string[] = [];
  let service: AlarmsService;
  let pg: Client;
  const T0 = Date.parse('2026-12-03T10:00:00Z');

  const callOn = async (
    a: NestFastifyApplication,
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    payload?: unknown,
  ) => {
    const res = await a.inject({
      method,
      url: `/api/v1${url}`,
      headers: payload === undefined ? {} : { 'content-type': 'application/json' },
      payload: payload === undefined ? undefined : JSON.stringify(payload),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.statusCode, body: res.json() as any };
  };
  const call = (m: 'GET' | 'POST' | 'PUT', u: string, p?: unknown) => callOn(app, m, u, p);
  const push = async (devices: Record<string, unknown>) => {
    for (const r of upstream) r.write(sse('delta', { devices }));
    await new Promise((r) => setTimeout(r, 60));
  };
  const output = (over: Record<string, unknown> = {}) => ({
    id: 'light',
    name: 'Test light',
    enabled: true,
    host: '127.0.0.1',
    port: mbPort,
    unitId: 1,
    kind: 'coil',
    address: 0,
    onValue: 1,
    offValue: 0,
    trigger: { priorities: ['high'] },
    mode: 'while_active',
    ...over,
  });
  const status = async (id = 'light') =>
    (await call('GET', '/alarm-outputs/status?siteId=s1')).body.statuses.find(
      (s: { id: string }) => s.id === id,
    );

  beforeAll(async () => {
    modbus = createTcp((s) => {
      s.on('data', (d) => {
        const fc = d[7]!;
        const addr = d.readUInt16BE(8);
        const val = d.readUInt16BE(10);
        writes.push(`${fc}:${addr}:${val}`);
        if (fc === 5) coils.set(addr, val === 0xff00 ? 1 : 0);
        s.write(d);
      });
      s.on('error', () => undefined);
    });
    await new Promise<void>((r) => modbus.listen(0, '127.0.0.1', r));
    mbPort = (modbus.address() as AddressInfo).port;

    fixture = await createFixture(adminDsn);
    collector = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        sse('snapshot', { devices: { 'mtr-10': dev(true, GOOD), 'empty-1': dev(true, GOOD) } }),
      );
      upstream.push(res);
    });
    await new Promise<void>((r) => collector.listen(0, '127.0.0.1', r));
    const liveUrl = `http://127.0.0.1:${(collector.address() as AddressInfo).port}/live/stream`;
    const base = {
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'off' as const,
      alarmEvalMs: 0,
      alarmOutputReassertMs: 0,
    };
    app = await createApp(
      { ...base, liveUrl, alarmOutputs: 'on', alarmOutputDeny: ['10.9.9.9:502'] },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    offApp = await createApp({ ...base, liveUrl: undefined }, false);
    await offApp.init();
    await offApp.getHttpAdapter().getInstance().ready();
    service = app.get(AlarmsService);
    const relay = app.get(LiveRelayService);
    await until(() => relay.status() === 'up' && relay.snapshot().devices.length === 2);
    pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
  });

  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await offApp?.close();
    for (const r of upstream) r.end();
    await new Promise((r) => collector?.close(r));
    await new Promise((r) => modbus?.close(r));
    await fixture?.drop();
  });

  it('starts empty and validates the body', async () => {
    const r = await call('GET', '/alarm-outputs?siteId=s1');
    expect(r.body).toEqual({ featureEnabled: true, outputs: [] });
    expect(
      (await call('PUT', '/alarm-outputs?siteId=s1', { outputs: [output({ unitId: 0 })] })).status,
    ).toBe(400);
    expect(
      (await call('PUT', '/alarm-outputs?siteId=s1', { outputs: [output({ onValue: 5 })] })).status,
    ).toBe(400);
    expect(
      (await call('PUT', '/alarm-outputs?siteId=s1', { outputs: [output(), output()] })).status,
    ).toBe(400);
    expect(
      (await call('PUT', '/alarm-outputs?siteId=s1', { outputs: [output({ host: 'a b' })] }))
        .status,
    ).toBe(400);
  });

  it('refuses outputs that target a meter connection or the deny list (422)', async () => {
    await pg.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ('mtr-gw', 's1', 'Gateway meter', 'generic', 3, '127.0.0.1:5999', true)`,
    );
    const a = await call('PUT', '/alarm-outputs?siteId=s1', {
      outputs: [output({ port: 5999, unitId: 3 })],
    });
    expect(a.status).toBe(422);
    expect(a.body.message).toMatch(/meter "mtr-gw"/);
    // another unit on the same host:port is not a configured meter
    const ok = await call('PUT', '/alarm-outputs?siteId=s1', {
      outputs: [output({ port: 5999, unitId: 4, enabled: false })],
    });
    expect(ok.status).toBe(200);
    const b = await call('PUT', '/alarm-outputs?siteId=s1', {
      outputs: [output({ host: '10.9.9.9', port: 502 })],
    });
    expect(b.status).toBe(422);
    expect(b.body.message).toMatch(/DENY/);
    expect(writes).toEqual([]);
  });

  it('writes off on save, Test ON/OFF flip the coil, and test is throttled', async () => {
    const put = await call('PUT', '/alarm-outputs?siteId=s1', { outputs: [output()] });
    expect(put.status).toBe(200);
    await until(() => coils.get(0) === 0 && writes.length === 1);
    expect(await status()).toMatchObject({ state: 'off', lastError: null });

    const on = await call('POST', '/alarm-outputs/light/test?siteId=s1', { state: 'on' });
    expect(on.status).toBe(201);
    expect(on.body.state).toBe('on');
    expect(coils.get(0)).toBe(1);
    const again = await call('POST', '/alarm-outputs/light/test?siteId=s1', { state: 'off' });
    expect(again.status).toBe(429);
    expect(coils.get(0)).toBe(1);
    await new Promise((r) => setTimeout(r, 1100));
    const off = await call('POST', '/alarm-outputs/light/test?siteId=s1', { state: 'off' });
    expect(off.body.state).toBe('off');
    expect(coils.get(0)).toBe(0);
    expect((await call('POST', '/alarm-outputs/nope/test?siteId=s1', { state: 'on' })).status).toBe(
      404,
    );
    expect(
      (await call('POST', '/alarm-outputs/light/test?siteId=s1', { state: 'maybe' })).status,
    ).toBe(400);
    expect(writes.every((w) => w.startsWith('5:'))).toBe(true);
  });

  it('follows a High alarm (while_active), writes only on change, and re-asserts', async () => {
    await new Promise((r) => setTimeout(r, 1100));
    await service.evaluateOnce(T0);
    const n = writes.length;
    await service.evaluateOnce(T0 + 1000); // nothing changed: no write
    expect(writes.length).toBe(n);

    await push({ 'mtr-10': dev(true, { ...GOOD, v_bn: 200 }) });
    await service.evaluateOnce(T0 + 2000);
    await service.evaluateOnce(T0 + 7500);
    await until(() => coils.get(0) === 1);
    expect(await status()).toMatchObject({ state: 'on' });
    const afterOn = writes.length;
    await service.evaluateOnce(T0 + 9000); // still active, no change event
    expect(writes.length).toBe(afterOn);

    // acknowledging does not switch a while_active output off
    const alarm = (await call('GET', '/alarms/active?siteId=s1')).body.items[0];
    await call('POST', `/alarms/${alarm.id}/ack`, {});
    await new Promise((r) => setTimeout(r, 100));
    expect(coils.get(0)).toBe(1);

    // re-assert writes the same value again
    await app.get(AlarmOutputService).reconcile(true);
    expect(writes.length).toBe(afterOn + 1);
    expect(coils.get(0)).toBe(1);

    await push({ 'mtr-10': dev(true, GOOD) });
    await service.evaluateOnce(T0 + 10_000);
    await service.evaluateOnce(T0 + 21_000);
    await until(() => coils.get(0) === 0);
    expect(await status()).toMatchObject({ state: 'off' });
  });

  it('until_ack stays on after the alarm cleared until it is acknowledged; kinds and node filters apply', async () => {
    const outs = [
      output({ id: 'ack', address: 1, mode: 'until_ack' }),
      output({ id: 'freq', address: 2, trigger: { priorities: ['high'], kinds: ['frequency'] } }),
      output({ id: 'node', address: 3, trigger: { priorities: ['high'], nodeId: 'nope' } }),
    ];
    expect((await call('PUT', '/alarm-outputs?siteId=s1', { outputs: outs })).status).toBe(200);
    await until(() => coils.get(1) === 0 && coils.get(2) === 0 && coils.get(3) === 0);

    await push({ 'mtr-10': dev(true, { ...GOOD, v_bn: 200 }) });
    await service.evaluateOnce(T0 + 30_000);
    await service.evaluateOnce(T0 + 36_000);
    await until(() => coils.get(1) === 1);
    expect(coils.get(2)).toBe(0); // voltage alarm does not match kinds: [frequency]
    expect(coils.get(3)).toBe(0);

    await push({ 'mtr-10': dev(true, GOOD) });
    await service.evaluateOnce(T0 + 37_000);
    await service.evaluateOnce(T0 + 48_000);
    await new Promise((r) => setTimeout(r, 150));
    expect(coils.get(1)).toBe(1); // cleared but unacknowledged
    const alarm = (await call('GET', '/alarms/history?siteId=s1&state=cleared&acknowledged=false'))
      .body.items[0];
    await call('POST', `/alarms/${alarm.id}/ack`, {});
    await until(() => coils.get(1) === 0);
  });

  it('records a write failure in the status and never throws into alarm evaluation', async () => {
    const dead = createTcp();
    await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r));
    const p = (dead.address() as AddressInfo).port;
    await new Promise<void>((r) => dead.close(() => r()));
    await call('PUT', '/alarm-outputs?siteId=s1', { outputs: [output({ id: 'dead', port: p })] });
    await until(async () => (await status('dead')).lastError !== null);
    expect(await status('dead')).toMatchObject({ state: 'unknown' });
    await new Promise((r) => setTimeout(r, 1100));
    const t = await call('POST', '/alarm-outputs/dead/test?siteId=s1', { state: 'on' });
    expect(t.status).toBe(502);
    await expect(service.evaluateOnce(T0 + 60_000)).resolves.toBeUndefined();
  });

  it('audits every PUT and every test', async () => {
    const r = await pg.query(
      `SELECT action, target_id, detail FROM app.audit_event WHERE action LIKE 'alarm_output_%' ORDER BY id`,
    );
    const actions = r.rows.map((x) => x.action);
    expect(actions.filter((a) => a === 'alarm_output_update').length).toBeGreaterThanOrEqual(5);
    expect(actions.filter((a) => a === 'alarm_output_test').length).toBeGreaterThanOrEqual(5);
    expect(r.rows.find((x) => x.action === 'alarm_output_test')!.detail).toMatchObject({
      state: 'on',
    });
  });

  it('with ALARM_OUTPUTS off: config readable, Test answers 409, nothing is written', async () => {
    const before = writes.length;
    await callOn(offApp, 'PUT', '/alarm-outputs?siteId=s1', { outputs: [output({ id: 'light' })] });
    const list = await callOn(offApp, 'GET', '/alarm-outputs?siteId=s1');
    expect(list.body.featureEnabled).toBe(false);
    const t = await callOn(offApp, 'POST', '/alarm-outputs/light/test?siteId=s1', { state: 'on' });
    expect(t.status).toBe(409);
    expect(t.body.message).toMatch(/ALARM_OUTPUTS=on/);
    await new Promise((r) => setTimeout(r, 100));
    expect(writes.length).toBe(before);
  });
});
