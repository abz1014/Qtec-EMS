import { createServer, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApp } from '../src/app.factory';
import { LiveRelayService as LiveRelayServiceToken } from '../src/live/live-relay.service';

const upstreamSnapshot = {
  generated_at: 'x',
  devices: {
    'mtr-10': {
      online: true,
      tags: {
        p_total: { value: 230, int: null, int_str: null, quality: 'good', time: 'T1', age_ms: 1 },
      },
    },
  },
};
const sse = (event: string, body: unknown) => `event: ${event}\ndata: ${JSON.stringify(body)}\n\n`;
const until = async (cond: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** Opens /live and collects the decoded text until aborted. */
async function openLive(base: string, headers: Record<string, string> = {}) {
  const ac = new AbortController();
  const res = await fetch(`${base}/api/v1/live`, { headers, signal: ac.signal });
  const out = { text: '', status: res.status, headers: res.headers, close: () => ac.abort() };
  if (res.status === 200 && res.body) {
    void (async () => {
      const dec = new TextDecoder();
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          out.text += dec.decode(chunk, { stream: true });
        }
      } catch {
        /* aborted */
      }
    })();
  }
  return out;
}

describe('GET /api/v1/live e2e (no database needed)', () => {
  let collector: Server;
  const upstream: ServerResponse[] = [];
  let app: NestFastifyApplication;
  let base: string;

  beforeAll(async () => {
    collector = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(sse('snapshot', upstreamSnapshot));
      upstream.push(res);
    });
    await new Promise<void>((r) => collector.listen(0, '127.0.0.1', r));
    const liveUrl = `http://127.0.0.1:${(collector.address() as AddressInfo).port}/live/stream`;
    // Port 1: the database is unreachable, which these tests do not need.
    app = await createApp(
      {
        databaseUrl: 'postgres://u:p@127.0.0.1:1/none',
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'off',
        liveUrl,
      },
      false,
    );
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    await until(() => upstream.length === 1);
  });

  afterAll(async () => {
    await app?.close();
    upstream.forEach((r) => r.destroy());
    collector.closeAllConnections();
    await new Promise((r) => collector.close(r));
  });

  it('relays snapshot, update and device events to many clients over one upstream connection', async () => {
    const a = await openLive(base, { origin: 'http://localhost:5173' });
    const b = await openLive(base);
    expect(a.status).toBe(200);
    expect(a.headers.get('content-type')).toMatch(/text\/event-stream/);
    expect(a.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(b.headers.get('access-control-allow-origin')).toBeNull();
    await until(() => a.text.includes('event: snapshot') && b.text.includes('event: snapshot'));
    expect(a.text).toContain(
      'data: {"devices":[{"id":"mtr-10","online":true,"values":{"p_total":{"v":230,"q":0,"t":"T1"}}}]}',
    );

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
    await until(() => a.text.includes('event: update') && b.text.includes('event: update'));
    expect(a.text).toContain('event: device\ndata: {"device_id":"mtr-10","online":false}');
    expect(a.text).toContain(
      'event: update\ndata: {"device_id":"mtr-10","key":"p_total","v":null,"q":2,"t":"T2"}',
    );
    expect(upstream).toHaveLength(1);

    // A late joiner gets the cached (already updated) snapshot.
    const c = await openLive(base);
    await until(() => c.text.includes('event: snapshot'));
    expect(c.text).toContain('"online":false');
    expect(c.text).toContain('"p_total":{"v":null,"q":2,"t":"T2"}');
    [a, b, c].forEach((x) => x.close());
  });

  it('reports live: up in /health', async () => {
    const res = await fetch(`${base}/api/v1/health`);
    expect(((await res.json()) as { live: string }).live).toBe('up');
  });

  it('refuses clients beyond the cap with a JSON 503', async () => {
    const relay = app.get(LiveRelayServiceToken);
    relay.maxClients = 1;
    const first = await openLive(base);
    await until(() => first.text.includes('event: snapshot'));
    const second = await fetch(`${base}/api/v1/live`);
    expect(second.status).toBe(503);
    expect(await second.json()).toMatchObject({ statusCode: 503 });
    first.close();
    await until(() => relay.clientCount() === 0);
    relay.maxClients = 50;
  });
});

describe('GET /api/v1/live with an unreachable collector', () => {
  let app: NestFastifyApplication;
  let base: string;

  beforeAll(async () => {
    app = await createApp(
      {
        databaseUrl: 'postgres://u:p@127.0.0.1:1/none',
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'off',
        liveUrl: 'http://127.0.0.1:1/live/stream',
      },
      false,
    );
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('still serves an empty snapshot and /health shows live: down', async () => {
    const a = await openLive(base);
    await until(() => a.text.includes('event: snapshot'));
    expect(a.text).toContain('data: {"devices":[]}');
    a.close();
    const h = await fetch(`${base}/api/v1/health`);
    expect(((await h.json()) as { live: string }).live).toBe('down');
  });
});

describe('GET /api/v1/live at shutdown', () => {
  it('app.close() ends an open stream and returns quickly; no new stream opens', async () => {
    const app = await createApp(
      {
        databaseUrl: 'postgres://u:p@127.0.0.1:1/none',
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'off',
        liveUrl: 'http://127.0.0.1:1/live/stream',
      },
      false,
    );
    await app.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    const relay = app.get(LiveRelayServiceToken);
    const a = await openLive(base);
    await until(() => a.text.includes('event: snapshot'));
    expect(relay.clientCount()).toBe(1);

    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      app.close().then(() => 'closed'),
      new Promise((r) => (timer = setTimeout(() => r('still open'), 5000))),
    ]);
    clearTimeout(timer);
    // without the fix the stream has to be dropped from here, or close() never ends
    a.close();
    expect(outcome).toBe('closed');
    expect(relay.clientCount()).toBe(0);
    expect(relay.subscribe({ send: () => true })).toBe(false);
  }, 30_000);
});
