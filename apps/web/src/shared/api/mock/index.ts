import * as engine from './engine';
import { setNoDataUnit } from './series';
import { mockAlarms, startMockAlarms } from './alarms';
import { countAlarmsAd3 } from '../../alarms/counts';
import type { AlarmCountsDto, AlarmDto, AlarmTransitionKind } from '@qtech-ems/contracts';
import { mockHandlers } from './handlers';
import { initMockAuth } from './handlers/auth';
import { fixtureLiveSource } from './fixtures/mockup/handlers';

/** Frame source for the live stream: the fixture's when fixture mode installed one, else the engine. */
const source = fixtureLiveSource ?? engine;

type Listener = (ev: MessageEvent) => void;

/** Alarm frames of the mock stream: `alarm_counts` (AD-B3 counting) and `alarm` on each change. */
class MockAlarmFrames {
  private counts = '';
  private seen = new Map<string, string>();
  constructor(private readonly emit: (type: string, data: unknown) => void) {}

  /** After a snapshot: the counts frame follows it, as on the real stream. */
  snapshot(): void {
    this.seen = new Map(mockAlarms().map((a) => [a.id, this.stateKey(a)]));
    this.sendCounts(true);
  }

  /** Once a second: counts when they changed, an `alarm` frame for each new/changed alarm. */
  tick(): void {
    const next = new Map<string, string>();
    for (const a of mockAlarms()) {
      const key = this.stateKey(a);
      next.set(a.id, key);
      const prev = this.seen.get(a.id);
      if (prev === key) continue;
      const transition: AlarmTransitionKind =
        prev === undefined ? (a.state === 'active' ? 'pickup' : 'dropout') : this.changed(prev, a);
      this.emit('alarm', { type: 'alarm', transition, alarm: a });
    }
    this.seen = next;
    this.sendCounts(false);
  }

  private stateKey(a: AlarmDto): string {
    return `${a.state}|${a.acknowledgedAt ?? ''}|${a.priority}`;
  }

  private changed(prev: string, a: AlarmDto): AlarmTransitionKind {
    const [state, acked] = prev.split('|');
    if (state !== a.state) return a.state === 'active' ? 'pickup' : 'dropout';
    return !acked && a.acknowledgedAt ? 'ack' : 'extreme';
  }

  private sendCounts(force: boolean): void {
    const counts: AlarmCountsDto = countAlarmsAd3(mockAlarms());
    const key = JSON.stringify(counts);
    if (!force && key === this.counts) return;
    this.counts = key;
    this.emit('alarm_counts', { type: 'alarm_counts', counts });
  }
}

class MockEventSource {
  onopen: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  private handlers: Record<string, Listener> = {};
  private timers: ReturnType<typeof setTimeout>[] = [];
  private iv: ReturnType<typeof setInterval> | undefined;
  /**
   * None in fixture mode: these frames are counted from the engine's alarms, not the fixture's, and would
   * overwrite the fixture counts (H3/M2/L3) in the store a moment after the stream opens. Without frames the
   * header and the alarm pages count the fixture's own `/alarms/active` (and keep polling it).
   */
  private alarmFrames = fixtureLiveSource
    ? null
    : new MockAlarmFrames((type, data) => this.emit(type, data));

  constructor(readonly url: string) {
    this.timers.push(
      setTimeout(() => {
        this.onopen?.(new Event('open'));
        for (const u of source.backfill()) this.emit('update', u);
        this.emit('snapshot', source.snapshot());
        // B1.4: alarm frames
        this.alarmFrames?.snapshot();
        this.iv = setInterval(() => {
          for (const u of source.tick()) this.emit('update', u);
          this.alarmFrames?.tick();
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
 * `window.__qtecMock.setOnline('mtr-10', false)` makes a meter stop answering (comms e2e).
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
    setOnline: engine.setOnline,
    /** A meter that recorded no energy at all: totals then name it as missing (B-2 e2e). */
    setNoData: (id: string, on: boolean) => {
      const d = engine.listDevices().find((x) => x.id === id);
      if (d) setNoDataUnit(d.unit_id, on);
    },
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

/**
 * Test hook: `sessionStorage['ems.mock.fail'] = '<path part>|<status>|<times>'` makes the first <times> calls whose
 * path contains <path part> answer with that HTTP status (a server outage), then the mock answers normally.
 */
function readMockFailure(): { part: string; status: number; left: number } | null {
  try {
    const [part, status, times] = (sessionStorage.getItem('ems.mock.fail') ?? '').split('|');
    if (!part || !status || !times) return null;
    return { part, status: Number(status), left: Number(times) };
  } catch {
    return null;
  }
}

/** Replace fetch (for the endpoints below) and EventSource with simulated ones. */
export function installMock(): void {
  const failure = readMockFailure();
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
    if (failure && failure.left > 0 && path.includes(failure.part)) {
      failure.left -= 1;
      return new Response(JSON.stringify({ statusCode: failure.status, message: 'mock outage' }), {
        status: failure.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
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
