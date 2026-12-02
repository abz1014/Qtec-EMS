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

  it('ignores malformed upstream data', () => {
    relay = new LiveRelayService({} as never);
    relay.onMessage('snapshot', '{not json');
    relay.onMessage('delta', 'null');
    expect(relay.snapshot()).toEqual({ devices: [] });
  });
});
