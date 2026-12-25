import { createServer, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { LiveClient, LiveRelayService } from './live-relay.service';

const snapshotBody = {
  generated_at: 'x',
  devices: {
    'mtr-10': {
      online: true,
      tags: {
        p_total: { value: 100, int: null, int_str: null, quality: 'good', time: 'T1', age_ms: 1 },
        e_act_del: { value: null, int: 5, int_str: '5', quality: 'good', time: 'T1', age_ms: 1 },
      },
    },
  },
};

const sse = (event: string, body: unknown) => `event: ${event}\ndata: ${JSON.stringify(body)}\n\n`;
const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('LiveRelayService', () => {
  let server: Server;
  let upstream: ServerResponse[];
  let connections: number;
  let url: string;
  let relay: LiveRelayService;

  beforeEach(async () => {
    upstream = [];
    connections = 0;
    server = createServer((req, res) => {
      connections++;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(sse('snapshot', snapshotBody));
      upstream.push(res);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/live/stream`;
  });

  afterEach(async () => {
    relay?.onModuleDestroy();
    upstream.forEach((r) => r.destroy());
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  const start = (overrides: Partial<LiveRelayService> = {}) => {
    relay = new LiveRelayService({ liveUrl: url } as never);
    Object.assign(relay, { backoffMinMs: 20, backoffMaxMs: 60 }, overrides);
    relay.onModuleInit();
  };
  const collect = () => {
    const frames: string[] = [];
    const client: LiveClient = { send: (c) => (frames.push(c), true) };
    return { frames, client };
  };

  it('closes every client at shutdown, even when one throws, and accepts no new one', () => {
    start({ maxClients: 5 });
    const closed: string[] = [];
    const client = (name: string, fail = false): LiveClient => ({
      send: () => true,
      close: () => {
        closed.push(name);
        if (fail) throw new Error('socket already gone');
      },
    });
    relay.subscribe(client('a'));
    relay.subscribe(client('b', true));
    relay.subscribe(client('c'));

    relay.onModuleDestroy();

    expect(closed).toEqual(['a', 'b', 'c']);
    expect(relay.clientCount()).toBe(0);
    expect(relay.closing()).toBe(true);
    expect(relay.subscribe(client('late'))).toBe(false);
    expect(relay.clientCount()).toBe(0);
  });

  it('caches the snapshot with normalized values and serves it to new clients', async () => {
    start();
    await until(() => relay.snapshot().devices.length === 1);
    expect(relay.status()).toBe('up');
    expect(relay.snapshot()).toEqual({
      devices: [
        {
          id: 'mtr-10',
          online: true,
          values: { p_total: { v: 100, q: 0, t: 'T1' }, e_act_del: { v: 5, q: 0, t: 'T1' } },
        },
      ],
    });
    const c = collect();
    expect(relay.subscribe(c.client)).toBe(true);
    expect(c.frames[0]).toMatch(/^event: snapshot\ndata: \{"devices":\[\{"id":"mtr-10"/);
  });

  it('fans deltas out as update and device events and uses one upstream connection', async () => {
    start();
    await until(() => relay.status() === 'up');
    const a = collect();
    const b = collect();
    relay.subscribe(a.client);
    relay.subscribe(b.client);
    upstream[0].write(
      sse('delta', {
        devices: {
          'mtr-10': {
            online: false,
            tags: { p_total: { value: null, quality: 'comm_fail', time: 'T2' } },
          },
        },
      }),
    );
    await until(() => a.frames.length >= 3 && b.frames.length >= 3);
    for (const f of [a.frames, b.frames]) {
      expect(f[1]).toBe('event: device\ndata: {"device_id":"mtr-10","online":false}\n\n');
      expect(f[2]).toBe(
        'event: update\ndata: {"device_id":"mtr-10","key":"p_total","v":null,"q":2,"t":"T2"}\n\n',
      );
    }
    expect(connections).toBe(1);
    expect(relay.snapshot().devices[0].online).toBe(false);
  });

  it('does not emit a device event when online is unchanged', async () => {
    start();
    await until(() => relay.status() === 'up');
    const a = collect();
    relay.subscribe(a.client);
    upstream[0].write(
      sse('delta', {
        devices: {
          'mtr-10': { online: true, tags: { p_total: { value: 1, quality: 'good', time: 'T3' } } },
        },
      }),
    );
    await until(() => a.frames.length >= 2);
    expect(a.frames.some((f) => f.startsWith('event: device'))).toBe(false);
  });

  it('enforces the client cap and supports unsubscribe', async () => {
    start({ maxClients: 2 });
    const [a, b, c] = [collect(), collect(), collect()];
    expect(relay.subscribe(a.client)).toBe(true);
    expect(relay.subscribe(b.client)).toBe(true);
    expect(relay.subscribe(c.client)).toBe(false);
    relay.unsubscribe(a.client);
    expect(relay.subscribe(c.client)).toBe(true);
  });

  it('reconnects with backoff, marks devices offline meanwhile and re-snapshots', async () => {
    start();
    await until(() => relay.status() === 'up');
    const a = collect();
    relay.subscribe(a.client);
    upstream[0].destroy();
    await until(() => relay.status() === 'down');
    expect(a.frames.some((f) => f.includes('"device_id":"mtr-10","online":false'))).toBe(true);
    await until(() => connections === 2 && relay.status() === 'up');
    await until(() => a.frames.filter((f) => f.startsWith('event: snapshot')).length >= 2);
    expect(relay.snapshot().devices[0].online).toBe(true);
  });

  it('reconnects after an idle timeout', async () => {
    start({ idleTimeoutMs: 80 });
    await until(() => connections >= 2);
  });

  it('sends pings to clients', async () => {
    start({ pingIntervalMs: 20 });
    const a = collect();
    relay.subscribe(a.client);
    await until(() => a.frames.some((f) => f.startsWith('event: ping')));
  });

  it('stays down but usable when the upstream is unreachable', async () => {
    relay = new LiveRelayService({ liveUrl: 'http://127.0.0.1:1/live/stream' } as never);
    Object.assign(relay, { backoffMinMs: 20, backoffMaxMs: 40, pingIntervalMs: 20 });
    relay.onModuleInit();
    const a = collect();
    expect(relay.subscribe(a.client)).toBe(true);
    expect(a.frames[0]).toBe('event: snapshot\ndata: {"devices":[]}\n\n');
    await until(() => a.frames.some((f) => f.startsWith('event: ping')));
    expect(relay.status()).toBe('down');
  });

  it('is disabled without a liveUrl', () => {
    relay = new LiveRelayService({} as never);
    relay.onModuleInit();
    expect(relay.status()).toBe('down');
  });

  it('keeps the counter unit in the snapshot a new or reconnecting page gets', () => {
    relay = new LiveRelayService({} as never);
    const e = { int_str: '1020000', quality: 'good', time: 'T1', unit: 'Wh' };
    relay.onMessage(
      'snapshot',
      JSON.stringify({ devices: { 'mtr-10': { online: true, tags: { e_act_del: e } } } }),
    );
    expect(relay.snapshot().devices[0]!.values['e_act_del']).toEqual({
      v: 1020000,
      q: 0,
      t: 'T1',
      u: 'Wh',
    });
  });

  it('ignores malformed upstream data', () => {
    relay = new LiveRelayService({} as never);
    relay.onMessage('snapshot', '{not json');
    relay.onMessage('delta', 'null');
    expect(relay.snapshot()).toEqual({ devices: [] });
  });
});

describe('LiveRelayService alarm publishing and listeners', () => {
  const delta = (online: boolean, v: number) =>
    JSON.stringify({
      devices: {
        'mtr-10': {
          online,
          tags: { p_total: { value: v, quality: 'good', time: 'T1', age_ms: 1 } },
        },
      },
    });
  const counts = (high: number) => ({
    high,
    medium: 0,
    low: 0,
    info: 0,
    unacked: high,
    shelved: 0,
  });
  const names = (frames: string[]) => frames.map((f) => f.split('\n')[0]);
  const countFrames = (frames: string[]) =>
    frames.filter((f) => f.startsWith('event: alarm_counts'));
  const mk = () => {
    const relay = new LiveRelayService({} as never);
    const frames: string[] = [];
    const client: LiveClient = { send: (c) => (frames.push(c), true) };
    return { relay, frames, client };
  };

  afterEach(() => jest.useRealTimers());

  it('notifies listeners of values, devices and snapshots', () => {
    const { relay } = mk();
    const events: string[] = [];
    relay.addListener({
      onValue: (id, key, v) => events.push(`value ${id} ${key} ${v.v}`),
      onDevice: (id, on) => events.push(`device ${id} ${on}`),
      onSnapshot: (s) => events.push(`snapshot ${s.devices.length}`),
    });
    relay.onMessage(
      'snapshot',
      JSON.stringify({ devices: { 'mtr-10': { online: true, tags: {} } } }),
    );
    relay.onMessage('delta', delta(false, 7));
    expect(events).toEqual(['snapshot 1', 'device mtr-10 false', 'value mtr-10 p_total 7']);
  });

  it('reports upstream up and down and marks devices offline', async () => {
    const body = JSON.stringify({ devices: { a: { online: true, tags: {} } } });
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`event: snapshot\ndata: ${body}\n\n`);
      setTimeout(() => res.destroy(), 50);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const relay = new LiveRelayService({
      liveUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/s`,
    } as never);
    Object.assign(relay, { backoffMinMs: 5000, backoffMaxMs: 5000 });
    const events: string[] = [];
    relay.addListener({
      onUpstream: (s) => events.push(`upstream ${s}`),
      onDevice: (id, on) => events.push(`device ${id} ${on}`),
    });
    relay.onModuleInit();
    await until(() => events.includes('upstream down'));
    relay.onModuleDestroy();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    expect(events).toEqual(['upstream up', 'device a false', 'upstream down']);
  });

  it('stops notifying after unsubscribe and survives a throwing listener', () => {
    const { relay } = mk();
    const seen: string[] = [];
    relay.addListener({
      onDevice: () => {
        throw new Error('boom');
      },
    });
    const off = relay.addListener({ onDevice: (id) => seen.push(id) });
    relay.onMessage('delta', delta(true, 1));
    off();
    relay.onMessage('delta', delta(false, 1));
    expect(seen).toEqual(['mtr-10']);
  });

  it('publish reaches every client', () => {
    const { relay, client, frames } = mk();
    const other = mk();
    relay.subscribe(client);
    relay.subscribe(other.client);
    relay.publish('alarm', { type: 'alarm', transition: 'pickup' });
    relay.publish('incident', { type: 'incident' });
    for (const f of [frames, other.frames]) {
      expect(f.slice(-2)).toEqual([
        'event: alarm\ndata: {"type":"alarm","transition":"pickup"}\n\n',
        'event: incident\ndata: {"type":"incident"}\n\n',
      ]);
    }
  });

  it('sends no alarm_counts after a snapshot without a provider', () => {
    const { relay, client, frames } = mk();
    relay.subscribe(client);
    relay.onMessage('snapshot', JSON.stringify({ devices: {} }));
    expect(names(frames)).toEqual(['event: snapshot', 'event: snapshot']);
  });

  it('follows a snapshot with an alarm_counts frame when a provider is set', () => {
    const { relay, client, frames } = mk();
    relay.setAlarmCountsProvider(() => counts(2));
    relay.subscribe(client);
    expect(names(frames)).toEqual(['event: snapshot', 'event: alarm_counts']);
    expect(frames[1]).toBe(
      `event: alarm_counts\ndata: ${JSON.stringify({ type: 'alarm_counts', counts: counts(2) })}\n\n`,
    );
    frames.length = 0;
    relay.onMessage('snapshot', JSON.stringify({ devices: {} }));
    expect(names(frames)).toEqual(['event: snapshot', 'event: alarm_counts']);
  });

  it('survives a throwing or null counts provider', () => {
    const { relay, client, frames } = mk();
    relay.setAlarmCountsProvider(() => {
      throw new Error('x');
    });
    relay.subscribe(client);
    relay.setAlarmCountsProvider(() => null);
    relay.onMessage('snapshot', JSON.stringify({ devices: {} }));
    expect(countFrames(frames)).toHaveLength(0);
  });

  it('debounces alarm_counts to one frame per second with the newest value', () => {
    jest.useFakeTimers();
    const { relay, client, frames } = mk();
    relay.subscribe(client);
    const f = (n: number) => ({ type: 'alarm_counts', counts: counts(n) });
    relay.publish('alarm_counts', f(1));
    relay.publish('alarm_counts', f(2));
    relay.publish('alarm_counts', f(3));
    expect(countFrames(frames)).toHaveLength(1);
    jest.advanceTimersByTime(999);
    expect(countFrames(frames)).toHaveLength(1);
    jest.advanceTimersByTime(2);
    const sent = countFrames(frames);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('"high":3');
    // a quiet second later, the next one goes out at once
    jest.advanceTimersByTime(1500);
    relay.publish('alarm_counts', f(4));
    expect(countFrames(frames)).toHaveLength(3);
    relay.onModuleDestroy();
  });

  it('does not delay alarm and incident frames', () => {
    jest.useFakeTimers();
    const { relay, client, frames } = mk();
    relay.subscribe(client);
    for (let i = 0; i < 3; i++) relay.publish('alarm', { i });
    expect(frames.filter((x) => x.startsWith('event: alarm\n'))).toHaveLength(3);
  });

  it('publish after shutdown sends nothing and starts no timer', () => {
    jest.useFakeTimers();
    const { relay, client, frames } = mk();
    relay.subscribe(client);
    frames.length = 0;
    relay.onModuleDestroy();
    relay.publish('alarm_counts', { type: 'alarm_counts', counts: counts(1) });
    relay.publish('alarm_counts', { type: 'alarm_counts', counts: counts(2) });
    relay.publish('alarm', { i: 1 });
    jest.advanceTimersByTime(5000);
    expect(frames).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('counts after an upstream snapshot go through the debounce window (no stale pending value)', () => {
    jest.useFakeTimers();
    const { relay, client, frames } = mk();
    let high = 1;
    relay.setAlarmCountsProvider(() => counts(high));
    relay.subscribe(client);
    frames.length = 0;
    relay.publish('alarm_counts', { type: 'alarm_counts', counts: counts(5) }); // sent at once
    relay.publish('alarm_counts', { type: 'alarm_counts', counts: counts(6) }); // waits for the window
    high = 7;
    relay.onMessage('snapshot', JSON.stringify({ devices: {} }));
    jest.advanceTimersByTime(2000);
    const sent = countFrames(frames);
    expect(sent[sent.length - 1]).toContain('"high":7');
    expect(sent.some((f) => f.includes('"high":6'))).toBe(false);
    relay.onModuleDestroy();
  });
});
