import * as engine from './engine';
import { startMockAlarms } from './alarms';
import { mockHandlers } from './handlers';
import { initMockAuth } from './handlers/auth';
import { fixtureLiveSource } from './fixtures/mockup/handlers';

/** Frame source for the live stream: the fixture's when fixture mode installed one, else the engine. */
const source = fixtureLiveSource ?? engine;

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
        for (const u of source.backfill()) this.emit('update', u);
        this.emit('snapshot', source.snapshot());
        // B1.4: alarm frames
        this.iv = setInterval(() => {
          for (const u of source.tick()) this.emit('update', u);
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

/**
 * Demo faults: `?mockFault=undervoltage:mtr-10` (comma list allowed) at load, and
 * `window.__qtecMock.setFault('mtr-10', 'undervoltage' | 'overvoltage' | null)` at any time. The Alarms
 * page's demo panel uses the same hook, so the feature never imports the mock engine.
 */
function installFaultHooks(): void {
  const KEY = 'ems.mock.faults';
  const persist = () => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(engine.getFaults()));
    } catch {
      /* storage unavailable: the fault just lasts for this page load */
    }
  };
  const hook = {
    setFault: (id: string, fault: engine.MockFault | null) => {
      engine.setFault(id, fault);
      persist();
    },
    getFaults: engine.getFaults,
  };
  (window as unknown as { __qtecMock: typeof hook }).__qtecMock = hook;
  // Faults survive a reload and the redirect from `/` (which drops the query string) for this tab.
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as Record<
      string,
      engine.MockFault
    >;
    for (const [id, f] of Object.entries(kept)) engine.setFault(id, f);
  } catch {
    /* ignore a corrupt value */
  }
  const raw = new URLSearchParams(location.search).get('mockFault') ?? '';
  for (const part of raw.split(',')) {
    const [fault, id] = part.split(':');
    if ((fault === 'undervoltage' || fault === 'overvoltage') && id) hook.setFault(id, fault);
  }
}

/** Replace fetch (for the endpoints below) and EventSource with simulated ones. */
export function installMock(): void {
  initMockAuth();
  installFaultHooks();
  startMockAlarms();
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
