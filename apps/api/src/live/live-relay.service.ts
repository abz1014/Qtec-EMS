import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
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

  // Tunables (overridden by tests).
  maxClients = 50;
  pingIntervalMs = 15_000;
  idleTimeoutMs = 45_000;
  backoffMinMs = 1_000;
  backoffMaxMs = 15_000;
  revalidateIntervalMs = SESSION_REVALIDATE_MS;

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
    this.abort?.abort();
    this.clients.clear();
  }

  /** 'up' while the upstream connection is established. */
  status(): 'up' | 'down' {
    return this.connected ? 'up' : 'down';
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

  /** Registers a client and sends it the cached snapshot. False when the client cap is reached. */
  subscribe(client: LiveClient): boolean {
    if (this.clients.size >= this.maxClients) return false;
    this.clients.add(client);
    if (!client.send(frame('snapshot', this.snapshot()))) this.clients.delete(client);
    return true;
  }

  unsubscribe(client: LiveClient): void {
    this.clients.delete(client);
  }

  /** Close every stream whose session was revoked, expired or whose user was disabled. */
  async revalidateSessions(): Promise<void> {
    if (!this.auth) return;
    const byHash = new Map<string, LiveClient[]>();
    for (const c of this.clients) {
      if (c.sessionHash) byHash.set(c.sessionHash, [...(byHash.get(c.sessionHash) ?? []), c]);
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
      }
    }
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
    this.broadcast(frame('snapshot', this.snapshot()));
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
      }
      for (const [key, t] of Object.entries(d.tags ?? {})) {
        const v = mapTag(t);
        state.values.set(key, v);
        this.broadcast(frame('update', { device_id: id, key, ...v }));
      }
    }
  }
}
