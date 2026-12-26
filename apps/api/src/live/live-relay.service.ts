import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import type { AlarmCountsDto } from '@qtech-ems/contracts';
import { AuthService } from '../auth/auth.service';
import { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { LiveValue, UpstreamBody, mapTag } from './normalize';
import { SseParser, frame } from './sse';

export interface LiveSnapshot {
  devices: { id: string; online: boolean; values: Record<string, LiveValue> }[];
}

/** A connected browser client. `send` returns false when the client is gone or too slow. */
export interface LiveClient {
  send(chunk: string): boolean;
  /** sha256 of the session token that opened the stream; absent when AUTH=off. */
  sessionHash?: string;
  /** Ends the stream (called when the session is revoked or expired). */
  close?(): void;
}

/** Open streams are re-checked against the session store this often (revoked/expired -> closed). */
export const SESSION_REVALIDATE_MS = 60_000;

/** In-process observer of the relay (the alarm engine, B1.10). Every callback is optional. */
export interface RelayListener {
  /** One tag value from an upstream delta. */
  onValue?(deviceId: string, key: string, value: LiveValue): void;
  /** A device went online/offline (also fired for every device when the upstream drops). */
  onDevice?(deviceId: string, online: boolean): void;
  /** A full upstream snapshot was applied. */
  onSnapshot?(snapshot: LiveSnapshot): void;
  /** The upstream connection came up or went down. */
  onUpstream?(status: 'up' | 'down'): void;
}

/** Supplies the current alarm counts; null when unknown. Set by the engine host (B1.10). */
export type AlarmCountsProvider = () => AlarmCountsDto | null;

/** `alarm_counts` frames are sent at most once per this many ms (the newest value wins). */
export const ALARM_COUNTS_DEBOUNCE_MS = 1000;

interface DeviceState {
  online: boolean;
  values: Map<string, LiveValue>;
}

/**
 * Keeps ONE connection to the collector's live SSE stream (LIVE_URL), caches the latest state and
 * fans normalized events out to browser clients. Read-only; reconnects with exponential backoff.
 */
@Injectable()
export class LiveRelayService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('LiveRelay');
  private readonly cache = new Map<string, DeviceState>();
  private readonly clients = new Set<LiveClient>();
  private abort: AbortController | undefined;
  private pingTimer: NodeJS.Timeout | undefined;
  private retryTimer: NodeJS.Timeout | undefined;
  private revalidateTimer: NodeJS.Timeout | undefined;
  private stopped = false;
  private connected = false;
  private readonly listeners = new Set<RelayListener>();
  private countsProvider: AlarmCountsProvider | undefined;
  private countsTimer: NodeJS.Timeout | undefined;
  private countsPending: unknown;
  private countsLastSentAt = 0;

  // Tunables (overridden by tests).
  maxClients = 50;
  pingIntervalMs = 15_000;
  idleTimeoutMs = 45_000;
  backoffMinMs = 1_000;
  backoffMaxMs = 15_000;
  revalidateIntervalMs = SESSION_REVALIDATE_MS;
  alarmCountsDebounceMs = ALARM_COUNTS_DEBOUNCE_MS;
  answerGraceMs = 1_000;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() private readonly auth?: AuthService,
  ) {}

  onModuleInit(): void {
    this.pingTimer = setInterval(
      () => this.broadcast(frame('ping', { t: new Date().toISOString() })),
      this.pingIntervalMs,
    );
    this.pingTimer.unref();
    this.revalidateTimer = setInterval(
      () => void this.revalidateSessions(),
      this.revalidateIntervalMs,
    );
    this.revalidateTimer.unref();
    if (!this.config.liveUrl) {
      this.log.log('live relay disabled (LIVE_URL off)');
      return;
    }
    void this.run(this.config.liveUrl);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    clearInterval(this.pingTimer);
    clearInterval(this.revalidateTimer);
    clearTimeout(this.retryTimer);
    clearTimeout(this.countsTimer);
    this.countsTimer = undefined;
    this.countsPending = undefined;
    this.abort?.abort();
    // An open stream keeps the HTTP server, and so app.close(), waiting for ever: end each one.
    for (const c of this.clients) {
      try {
        c.close?.();
      } catch (err) {
        this.log.warn(`closing a live client failed: ${(err as Error).message}`);
      }
    }
    this.clients.clear();
    this.listeners.clear();
  }

  /** Registers an in-process observer; returns its unsubscribe function. */
  addListener(listener: RelayListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Plugs in the alarm counts source: a snapshot is then followed by an `alarm_counts` frame. */
  setAlarmCountsProvider(provider: AlarmCountsProvider | undefined): void {
    this.countsProvider = provider;
  }

  /**
   * Sends one SSE frame to every client. `alarm_counts` frames are debounced to one per second (the
   * first goes out at once, later ones coalesce and the newest is sent when the window ends).
   */
  publish(event: string, data: unknown): void {
    if (this.stopped) return;
    if (event !== 'alarm_counts') {
      this.broadcast(frame(event, data));
      return;
    }
    const wait = this.countsLastSentAt + this.alarmCountsDebounceMs - Date.now();
    if (wait <= 0 && this.countsTimer === undefined) {
      this.sendCounts(data);
      return;
    }
    this.countsPending = data;
    if (this.countsTimer !== undefined) return;
    this.countsTimer = setTimeout(
      () => {
        this.countsTimer = undefined;
        const pending = this.countsPending;
        this.countsPending = undefined;
        if (pending !== undefined) this.sendCounts(pending);
      },
      Math.max(wait, 0),
    );
    this.countsTimer.unref();
  }

  private sendCounts(data: unknown): void {
    this.countsLastSentAt = Date.now();
    this.broadcast(frame('alarm_counts', data));
  }

  /** The current `alarm_counts` frame body, or undefined without a provider (or when it throws). */
  private countsFrame(): { type: 'alarm_counts'; counts: AlarmCountsDto } | undefined {
    if (!this.countsProvider) return undefined;
    try {
      const counts = this.countsProvider();
      return counts ? { type: 'alarm_counts', counts } : undefined;
    } catch (err) {
      this.log.warn(`alarm counts provider failed: ${(err as Error).message}`);
      return undefined;
    }
  }

  private notify(fn: (l: RelayListener) => void): void {
    for (const l of [...this.listeners]) {
      try {
        fn(l);
      } catch (err) {
        this.log.warn(`relay listener failed: ${(err as Error).message}`);
      }
    }
  }

  /** 'up' while the upstream connection is established. */
  status(): 'up' | 'down' {
    return this.connected ? 'up' : 'down';
  }

  /** True once the relay is shutting down: no new stream is accepted. */
  closing(): boolean {
    return this.stopped;
  }

  clientCount(): number {
    return this.clients.size;
  }

  snapshot(): LiveSnapshot {
    return {
      devices: [...this.cache.entries()].map(([id, d]) => ({
        id,
        online: d.online,
        values: Object.fromEntries(d.values),
      })),
    };
  }

  /** Registers a client and sends it the cached snapshot. False when the cap is reached or closing. */
  subscribe(client: LiveClient): boolean {
    if (this.stopped || this.clients.size >= this.maxClients) return false;
    this.clients.add(client);
    if (!client.send(frame('snapshot', this.snapshot()))) {
      this.clients.delete(client);
      return true;
    }
    const counts = this.countsFrame();
    if (counts && !client.send(frame('alarm_counts', counts))) this.clients.delete(client);
    return true;
  }

  unsubscribe(client: LiveClient): void {
    this.clients.delete(client);
  }

  /**
   * For the stream of the session that is asking and is being replaced: closed a moment after the answer, so that
   * the browser has its new cookie when the stream drops, and connects again without being sent to the sign-in.
   */
  revalidateAfterAnswer(): void {
    setTimeout(() => void this.revalidateSessions(), this.answerGraceMs).unref();
  }

  /**
   * Close every stream whose session was revoked, expired or whose user was disabled. `keep`: a session whose
   * streams are left for now (see `revalidateAfterAnswer`).
   */
  async revalidateSessions(keep?: string): Promise<void> {
    if (!this.auth) return;
    const byHash = new Map<string, LiveClient[]>();
    for (const c of this.clients) {
      if (c.sessionHash && c.sessionHash !== keep)
        byHash.set(c.sessionHash, [...(byHash.get(c.sessionHash) ?? []), c]);
    }
    for (const [hash, list] of byHash) {
      let valid: boolean;
      try {
        valid = await this.auth.isValid(hash);
      } catch (err) {
        this.log.warn(`session revalidation failed: ${(err as Error).message}`);
        continue; // keep the stream; retry next round
      }
      if (valid) continue;
      for (const c of list) {
        this.clients.delete(c);
        c.close?.();
      }
    }
  }

  private broadcast(chunk: string): void {
    for (const c of this.clients) {
      if (!c.send(chunk)) this.clients.delete(c);
    }
  }

  private async run(url: string): Promise<void> {
    let delay = this.backoffMinMs;
    while (!this.stopped) {
      const started = Date.now();
      try {
        await this.consume(url);
        this.log.warn('upstream stream ended');
      } catch (err) {
        if (this.stopped) return;
        this.log.warn(`upstream unavailable: ${(err as Error).message}`);
      }
      this.markDown();
      if (this.stopped) return;
      // A connection that lived a while resets the backoff.
      delay =
        Date.now() - started > 10_000 ? this.backoffMinMs : Math.min(delay * 2, this.backoffMaxMs);
      await new Promise<void>((resolve) => {
        this.retryTimer = setTimeout(resolve, delay);
        this.retryTimer.unref();
      });
    }
  }

  private async consume(url: string): Promise<void> {
    const ac = new AbortController();
    this.abort = ac;
    let idle: NodeJS.Timeout | undefined;
    const arm = () => {
      clearTimeout(idle);
      idle = setTimeout(() => ac.abort(new Error('idle timeout')), this.idleTimeoutMs);
    };
    try {
      arm();
      const res = await fetch(url, { headers: { accept: 'text/event-stream' }, signal: ac.signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      this.connected = true;
      this.log.log(`upstream connected (${url})`);
      this.notify((l) => l.onUpstream?.('up'));
      const parser = new SseParser();
      const decoder = new TextDecoder();
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        arm();
        for (const m of parser.push(decoder.decode(chunk, { stream: true }))) {
          this.onMessage(m.event, m.data);
        }
      }
    } finally {
      clearTimeout(idle);
    }
  }

  private markDown(): void {
    const was = this.connected;
    this.connected = false;
    if (!was) return;
    // Without an upstream nothing is known to be live: report every online device as offline.
    for (const [id, d] of this.cache) {
      if (d.online) {
        d.online = false;
        this.broadcast(frame('device', { device_id: id, online: false }));
        this.notify((l) => l.onDevice?.(id, false));
      }
    }
    this.notify((l) => l.onUpstream?.('down'));
  }

  /** Exposed for tests: handle one upstream message. */
  onMessage(event: string, data: string): void {
    if (event !== 'snapshot' && event !== 'delta') return;
    let body: UpstreamBody;
    try {
      body = JSON.parse(data) as UpstreamBody;
    } catch {
      this.log.warn(`ignoring malformed upstream ${event}`);
      return;
    }
    if (typeof body !== 'object' || body === null) return;
    if (event === 'snapshot') this.applySnapshot(body);
    else this.applyDelta(body);
  }

  private applySnapshot(body: UpstreamBody): void {
    this.cache.clear();
    for (const [id, d] of Object.entries(body.devices ?? {})) {
      const values = new Map<string, LiveValue>();
      for (const [key, t] of Object.entries(d.tags ?? {})) values.set(key, mapTag(t));
      this.cache.set(id, { online: d.online === true, values });
    }
    const snap = this.snapshot();
    this.broadcast(frame('snapshot', snap));
    const counts = this.countsFrame();
    if (counts) {
      // a fresher value than anything waiting in the debounce window
      clearTimeout(this.countsTimer);
      this.countsTimer = undefined;
      this.countsPending = undefined;
      this.sendCounts(counts);
    }
    this.notify((l) => l.onSnapshot?.(snap));
  }

  private applyDelta(body: UpstreamBody): void {
    for (const [id, d] of Object.entries(body.devices ?? {})) {
      let state = this.cache.get(id);
      const isNew = state === undefined;
      if (!state) {
        state = { online: false, values: new Map() };
        this.cache.set(id, state);
      }
      const online = d.online === true;
      if (isNew || state.online !== online) {
        state.online = online;
        this.broadcast(frame('device', { device_id: id, online }));
        this.notify((l) => l.onDevice?.(id, online));
      }
      for (const [key, t] of Object.entries(d.tags ?? {})) {
        const v = mapTag(t);
        state.values.set(key, v);
        this.broadcast(frame('update', { device_id: id, key, ...v }));
        this.notify((l) => l.onValue?.(id, key, v));
      }
    }
  }
}
