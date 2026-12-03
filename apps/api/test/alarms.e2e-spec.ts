import { createServer, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { AlarmsService } from '../src/alarms/alarms.service';
import { LiveRelayService } from '../src/live/live-relay.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const sse = (event: string, body: unknown) => `event: ${event}\ndata: ${JSON.stringify(body)}\n\n`;
const tag = (value: number) => ({ value, quality: 'good', time: 'T' });
const dev = (online: boolean, tags: Record<string, number>) => ({
  online,
  tags: Object.fromEntries(Object.entries(tags).map(([k, v]) => [k, tag(v)])),
});
const GOOD = { v_an: 230, v_bn: 230, v_cn: 230, freq: 50, pf_total: 0.95, p_total: 100_000 };
const until = async (cond: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('alarms e2e (evaluation, acknowledge, rules)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let collector: Server;
  const upstream: ServerResponse[] = [];
  let service: AlarmsService;
  let relay: LiveRelayService;
  let pg: Client;
  const T0 = Date.parse('2026-12-03T10:00:00Z');

  const push = async (devices: Record<string, unknown>, event = 'delta') => {
    for (const r of upstream) r.write(sse(event, { devices }));
    await new Promise((r) => setTimeout(r, 60));
  };
  const call = async (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: unknown,
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: payload === undefined ? {} : { 'content-type': 'application/json' },
      payload: payload === undefined ? undefined : JSON.stringify(payload),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.statusCode, body: res.json() as any };
  };
  const active = () => call('GET', '/alarms/active?siteId=s1');

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    collector = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        sse('snapshot', {
          devices: { 'mtr-10': dev(true, GOOD), 'empty-1': dev(true, GOOD) },
        }),
      );
      upstream.push(res);
    });
    await new Promise<void>((r) => collector.listen(0, '127.0.0.1', r));
    const liveUrl = `http://127.0.0.1:${(collector.address() as AddressInfo).port}/live/stream`;
    app = await createApp(
      {
        databaseUrl: fixture.dsn,
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'off',
        liveUrl,
        alarmEvalMs: 0,
      },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    service = app.get(AlarmsService);
    relay = app.get(LiveRelayService);
    await until(() => relay.status() === 'up' && relay.snapshot().devices.length === 2);
    pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
  });

  afterAll(async () => {
    await pg?.end();
    await app?.close();
    for (const r of upstream) r.end();
    await new Promise((r) => collector?.close(r));
    await fixture?.drop();
  });

  it('seeds the default rules on first read', async () => {
    const r = await call('GET', '/alarms/rules?siteId=s1');
    expect(r.status).toBe(200);
    expect(r.body.rules.map((x: { kind: string }) => x.kind).sort()).toEqual([
      'comm_loss',
      'demand_mdi',
      'frequency',
      'power_factor',
      'voltage_ln',
    ]);
    expect((await call('GET', '/alarms/rules?siteId=s1')).body.rules).toHaveLength(5);
    expect((await call('GET', '/alarms/rules?siteId=nope')).status).toBe(404);
  });

  it('raises a High alarm after the debounce, tracks the peak, acknowledges with an audit entry and clears', async () => {
    await service.evaluateOnce(T0);
    expect((await active()).body.counts).toEqual({ high: 0, medium: 0, low: 0, unacknowledged: 0 });

    await push({ 'mtr-10': dev(true, { ...GOOD, v_bn: 200 }) });
    await service.evaluateOnce(T0 + 1000);
    expect((await active()).body.items).toHaveLength(0); // still debouncing
    await service.evaluateOnce(T0 + 6500);
    const a = await active();
    expect(a.body.counts).toEqual({ high: 1, medium: 0, low: 0, unacknowledged: 1 });
    const alarm = a.body.items[0];
    expect(alarm).toMatchObject({
      kind: 'voltage_ln',
      deviceId: 'mtr-10',
      priority: 'high',
      state: 'active',
      peakValue: 200,
      threshold: 207,
      unit: 'V',
      direction: 'low',
      detail: { phase: 'L2', nominal: 230 },
      acknowledgedAt: null,
    });
    expect(new Date(alarm.startedAt).getTime()).toBe(T0 + 6500);

    await push({ 'mtr-10': dev(true, { ...GOOD, v_bn: 195 }) });
    await service.evaluateOnce(T0 + 8000);
    expect((await active()).body.items[0]).toMatchObject({ peakValue: 195, lastValue: 195 });

    const ack = await call('POST', `/alarms/${alarm.id}/ack`, { note: 'checking the feeder' });
    expect(ack.status).toBe(201);
    expect(ack.body).toMatchObject({ acknowledgedBy: 'dev', ackNote: 'checking the feeder' });
    expect((await active()).body.counts).toMatchObject({ high: 1, unacknowledged: 0 });
    await call('POST', `/alarms/${alarm.id}/ack`, { note: 'again' });
    const audit = await pg.query(
      `SELECT actor_name, target_id, detail FROM app.audit_event WHERE action = 'alarm_ack'`,
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({ actor_name: 'dev', target_id: alarm.id });
    expect(audit.rows[0].detail).toMatchObject({ note: 'checking the feeder', priority: 'high' });
    expect(
      (await call('POST', `/alarms/${'0'.repeat(8)}-0000-4000-8000-000000000000/ack`, {})).status,
    ).toBe(404);

    // 207.5 V is inside the limit but within the hysteresis margin: stays active
    await push({ 'mtr-10': dev(true, { ...GOOD, v_bn: 207.5 }) });
    await service.evaluateOnce(T0 + 20_000);
    await service.evaluateOnce(T0 + 40_000);
    expect((await active()).body.items).toHaveLength(1);

    await push({ 'mtr-10': dev(true, GOOD) });
    await service.evaluateOnce(T0 + 41_000);
    expect((await active()).body.items).toHaveLength(1); // clear delay not over
    await service.evaluateOnce(T0 + 52_000);
    expect((await active()).body.counts.high).toBe(0);
    const h = await call('GET', '/alarms/history?siteId=s1&state=cleared');
    expect(h.body.items).toHaveLength(1);
    expect(h.body.items[0]).toMatchObject({ state: 'cleared', peakValue: 195, lastValue: 230 });
    expect(new Date(h.body.items[0].clearedAt).getTime()).toBe(T0 + 52_000);
  });

  it('raises communication loss from the live online flag and ignores a down collector link', async () => {
    await push({ 'empty-1': dev(false, {}) });
    await service.evaluateOnce(T0 + 60_000);
    await service.evaluateOnce(T0 + 91_000);
    const a = await active();
    expect(a.body.items.map((i: { kind: string }) => i.kind)).toEqual(['comm_loss']);
    expect(a.body.items[0]).toMatchObject({
      deviceId: 'empty-1',
      priority: 'high',
      direction: 'lost',
    });
    await push({ 'empty-1': dev(true, GOOD) });
    await service.evaluateOnce(T0 + 92_000);
    await service.evaluateOnce(T0 + 103_000);
    expect((await active()).body.items).toHaveLength(0);
  });

  it('pages and filters the history', async () => {
    const all = await call('GET', '/alarms/history?siteId=s1&limit=1');
    expect(all.body.items).toHaveLength(1);
    expect(all.body.nextCursor).toEqual(expect.any(String));
    const next = await call(
      'GET',
      `/alarms/history?siteId=s1&limit=1&cursor=${all.body.nextCursor}`,
    );
    expect(next.body.items).toHaveLength(1);
    expect(next.body.items[0].id).not.toBe(all.body.items[0].id);
    expect(next.body.nextCursor).toBeNull();
    const only = await call('GET', '/alarms/history?siteId=s1&kind=comm_loss&priority=high');
    expect(only.body.items.map((i: { kind: string }) => i.kind)).toEqual(['comm_loss']);
    expect(
      (await call('GET', '/alarms/history?siteId=s1&acknowledged=true')).body.items,
    ).toHaveLength(1);
    expect(
      (await call('GET', '/alarms/history?siteId=s1&deviceId=mtr-10')).body.items,
    ).toHaveLength(1);
    expect((await call('GET', '/alarms/history?priority=urgent')).status).toBe(400);
    expect((await call('GET', '/alarms/history?cursor=zzz')).status).toBe(400);
  });

  it('rules are configurable per site: a wider band suppresses the alarm, a disabled rule closes it', async () => {
    const rules = (await call('GET', '/alarms/rules?siteId=s1')).body.rules;
    const volt = rules.find((r: { kind: string }) => r.kind === 'voltage_ln');
    const upd = await call('PUT', `/alarms/rules/${volt.id}`, {
      params: { tolPct: 20 },
      priority: 'medium',
      raiseDelayS: 0,
    });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ priority: 'medium', params: { nominalV: null, tolPct: 20 } });
    await push({ 'mtr-10': dev(true, { ...GOOD, v_an: 200 }) });
    await service.evaluateOnce(T0 + 200_000);
    expect((await active()).body.items).toHaveLength(0); // 200 V is inside 184..276

    await call('PUT', `/alarms/rules/${volt.id}`, { params: { tolPct: 10 } });
    await service.evaluateOnce(T0 + 201_000);
    expect((await active()).body.counts).toMatchObject({ high: 0, medium: 1 });

    await call('PUT', `/alarms/rules/${volt.id}`, { enabled: false });
    await service.evaluateOnce(T0 + 202_000);
    expect((await active()).body.items).toHaveLength(0);
    await call('PUT', `/alarms/rules/${volt.id}`, { enabled: true });

    const audits = await pg.query(
      `SELECT action FROM app.audit_event WHERE action LIKE 'alarm_rule%'`,
    );
    expect(audits.rows.length).toBeGreaterThanOrEqual(4);
  });

  it('validates and protects rule changes', async () => {
    const body = { kind: 'frequency', priority: 'low' };
    expect((await call('POST', '/alarms/rules', { ...body, siteId: 's1' })).status).toBe(409);
    expect(
      (await call('POST', '/alarms/rules', { ...body, siteId: 's1', scopeNodeId: 'ghost' })).status,
    ).toBe(422);
    expect(
      (
        await call('POST', '/alarms/rules', {
          kind: 'demand_mdi',
          priority: 'low',
          scopeNodeId: 'x',
        })
      ).status,
    ).toBe(422);
    expect((await call('POST', '/alarms/rules', { kind: 'nope', priority: 'low' })).status).toBe(
      400,
    );
    const volt = (await call('GET', '/alarms/rules?siteId=s1')).body.rules.find(
      (r: { kind: string }) => r.kind === 'voltage_ln',
    );
    expect((await call('PUT', `/alarms/rules/${volt.id}`, { params: { tolPct: -1 } })).status).toBe(
      422,
    );
    expect((await call('PUT', `/alarms/rules/${volt.id}`, { params: { bogus: 1 } })).status).toBe(
      422,
    );
    expect((await call('PUT', `/alarms/rules/${volt.id}`, { priority: 'urgent' })).status).toBe(
      400,
    );
    expect((await call('PUT', '/alarms/rules/nope', { enabled: true })).status).toBe(404);
    const del = await call('DELETE', `/alarms/rules/${volt.id}`);
    expect(del.status).toBe(200);
    expect((await call('DELETE', `/alarms/rules/${volt.id}`)).status).toBe(404);
    expect((await call('GET', '/alarms/rules?siteId=s1')).body.rules).toHaveLength(4); // not re-seeded
  });
});
