import * as engine from './engine';
import * as history from './history';

type Listener = (ev: MessageEvent) => void;

class MockEventSource {
  onopen: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  private handlers: Record<string, Listener> = {};
  private timers: ReturnType<typeof setTimeout>[] = [];
  private iv: ReturnType<typeof setInterval> | undefined;

  constructor(readonly url: string) {
    this.timers.push(
      setTimeout(() => {
        this.onopen?.(new Event('open'));
        for (const u of engine.backfill()) this.emit('update', u);
        this.emit('snapshot', engine.snapshot());
        this.iv = setInterval(() => {
          for (const u of engine.tick()) this.emit('update', u);
        }, 1000);
        this.timers.push(
          setInterval(() => this.emit('ping', {}), 15_000) as unknown as ReturnType<
            typeof setTimeout
          >,
        );
      }, 250),
    );
  }
  addEventListener(type: string, fn: Listener) {
    this.handlers[type] = fn;
  }
  close() {
    clearInterval(this.iv);
    this.timers.forEach((t) => clearTimeout(t));
  }
  private emit(type: string, data: unknown) {
    this.handlers[type]?.({ data: JSON.stringify(data) } as MessageEvent);
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Replace fetch (for the endpoints below) and EventSource with simulated ones. */
export function installMock(): void {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      location.origin,
    );
    if (!url.pathname.startsWith('/api/v1/')) return realFetch(input, init);
    await new Promise((r) => setTimeout(r, 120));
    const p = url.pathname.slice('/api/v1'.length);
    if (p === '/overview') return json(engine.overview());
    if (p === '/devices') return json(engine.listDevices());
    if (p === '/health') return json({ status: 'ok', mock: true });
    if (p === '/energy') {
      const r = history.energy(url.searchParams);
      return 'error' in r
        ? json({ statusCode: 400, error: 'Bad Request', message: r.error }, 400)
        : json(r);
    }
    if (p === '/events') return json(history.events(url.searchParams));
    const latest = /^\/devices\/([^/]+)\/latest$/.exec(p);
    if (latest) {
      const d = engine.latest(decodeURIComponent(latest[1]!));
      return d
        ? json(d)
        : json({ statusCode: 404, error: 'Not Found', message: 'unknown device' }, 404);
    }
    const dev = /^\/devices\/([^/]+)\/tags\/([^/]+)\/trend$/.exec(p);
    if (dev) {
      const from = Date.parse(url.searchParams.get('from') ?? '');
      const to = Date.parse(url.searchParams.get('to') ?? '');
      const t = engine.trend(decodeURIComponent(dev[1]!), decodeURIComponent(dev[2]!), from, to);
      return t
        ? json(t)
        : json({ statusCode: 404, error: 'Not Found', message: 'unknown tag' }, 404);
    }
    const tagsM = /^\/devices\/([^/]+)\/tags$/.exec(p);
    if (tagsM) {
      const t = engine.tags(decodeURIComponent(tagsM[1]!));
      return t
        ? json(t)
        : json({ statusCode: 404, error: 'Not Found', message: 'unknown device' }, 404);
    }
    const one = /^\/devices\/([^/]+)$/.exec(p);
    if (one) {
      const d = engine.getDevice(decodeURIComponent(one[1]!));
      return d
        ? json(d)
        : json({ statusCode: 404, error: 'Not Found', message: 'unknown device' }, 404);
    }
    return realFetch(input, init); // other endpoints go to the real API via the dev proxy
  };
  (window as unknown as { EventSource: unknown }).EventSource = MockEventSource;
  console.info('[mock] simulated API and live stream active (VITE_MOCK=1)');
}
