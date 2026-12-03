import * as engine from './engine';
import { mockHandlers } from './handlers';
import { initMockAuth } from './handlers/auth';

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

/** Replace fetch (for the endpoints below) and EventSource with simulated ones. */
export function installMock(): void {
  initMockAuth();
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      location.origin,
    );
    if (!url.pathname.startsWith('/api/v1/')) return realFetch(input, init);
    await new Promise((r) => setTimeout(r, 120));
    const path = url.pathname.slice('/api/v1'.length);
    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    let body: unknown;
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        /* not JSON */
      }
    }
    const headers = new Headers(init?.headers);
    for (const handler of mockHandlers) {
      const res = handler({ path, url, method, body, headers });
      if (res) return res;
    }
    return realFetch(input, init); // other endpoints go to the real API via the dev proxy
  };
  (window as unknown as { EventSource: unknown }).EventSource = MockEventSource;
  console.info('[mock] simulated API and live stream active (VITE_MOCK=1)');
}
