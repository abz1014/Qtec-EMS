import type { Logger } from '@nestjs/common';

/** What the limiter needs from storage (SecurityRepository implements it). */
export interface LoginAttemptStore {
  probeLoginAttempts(): Promise<void>;
  listLoginFailures(key: string, since: Date): Promise<Date[]>;
  addLoginFailure(key: string, at: Date): Promise<void>;
  clearLoginFailures(key: string): Promise<void>;
  purgeLoginFailures(before: Date): Promise<number>;
}

/** 'db': failures are stored (survive a restart). 'memory': the store is unusable, the in-memory counts decide. */
export type LimiterMode = 'db' | 'memory';

const ERROR_EVERY_MS = 60_000;
const PROBE_EVERY_MS = 10_000;

/**
 * Per-IP limiter for failed logins (sliding window). The decision is always taken on the in-memory list, so a burst
 * of parallel guesses is counted synchronously. With a store, each failure is also written to `login_attempt` and the
 * list of an address is loaded from it the first time the address is seen after a start, so the counts survive a
 * restart. When the store fails (table missing, database down) the limiter keeps enforcing from memory, logs ONE
 * error per minute and reports mode 'memory'; it never refuses every login because of a storage fault.
 */
export class LoginLimiter {
  private readonly failures = new Map<string, number[]>();
  private readonly hydrated = new Set<string>();
  /** Loads in flight, so parallel first attempts from one address share one load (merged once). */
  private readonly loading = new Map<string, Promise<void>>();
  private usable = true;
  private lastError = 0;
  private lastProbe = 0;

  constructor(
    public maxFailures = 20,
    public windowMs = 15 * 60_000,
    private readonly store?: LoginAttemptStore,
    private readonly log?: Pick<Logger, 'error' | 'log'>,
  ) {}

  /** 'db' when a store is configured and its last operation worked. */
  get mode(): LimiterMode {
    return this.store && this.usable ? 'db' : 'memory';
  }

  private recent(ip: string, now: number): number[] {
    const list = (this.failures.get(ip) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length) this.failures.set(ip, list);
    else this.failures.delete(ip);
    return list;
  }

  isBlocked(ip: string, now = Date.now()): boolean {
    return this.recent(ip, now).length >= this.maxFailures;
  }

  recordFailure(ip: string, now = Date.now()): void {
    const list = this.recent(ip, now);
    list.push(now);
    this.failures.set(ip, list);
    if (this.failures.size > 10_000) {
      this.failures.clear(); // memory guard
      this.hydrated.clear(); // the stored failures are loaded again when an address returns
    }
  }

  /** Takes back the one failure recorded at `at`: an attempt that ended before any password was checked. */
  takeBack(ip: string, at: number): void {
    const list = this.failures.get(ip);
    const i = list?.indexOf(at) ?? -1;
    if (i >= 0) list!.splice(i, 1);
  }

  clear(ip: string): void {
    this.failures.delete(ip);
  }

  private fault(what: string, err: unknown): void {
    this.usable = false;
    const now = Date.now();
    if (now - this.lastError >= ERROR_EVERY_MS) {
      this.lastError = now;
      this.log?.error(
        `login limiter: ${what} failed, using the in-memory limiter: ${(err as Error).message}`,
      );
    }
  }

  private ok(): void {
    if (!this.usable) this.log?.log('login limiter: the store works again');
    this.usable = true;
  }

  /** Loads the stored failures of an address once per process. Call before isBlocked. */
  async hydrate(ip: string, now = Date.now()): Promise<void> {
    if (!this.store || this.hydrated.has(ip)) return;
    let load = this.loading.get(ip);
    if (!load) {
      load = this.load(this.store, ip, now).finally(() => this.loading.delete(ip));
      this.loading.set(ip, load);
    }
    await load;
  }

  private async load(store: LoginAttemptStore, ip: string, now: number): Promise<void> {
    try {
      const rows = await store.listLoginFailures(ip, new Date(now - this.windowMs));
      this.ok();
      this.hydrated.add(ip);
      if (rows.length === 0) return;
      const have = this.failures.get(ip) ?? [];
      this.failures.set(
        ip,
        [...rows.map((d) => d.getTime()), ...have].sort((a, b) => a - b),
      );
    } catch (err) {
      this.fault('reading the stored failures', err);
    }
  }

  /** Stores one failure (after recordFailure). A storage fault is logged and swallowed. */
  async persistFailure(ip: string, now = Date.now()): Promise<void> {
    if (!this.store) return;
    try {
      await this.store.addLoginFailure(ip, new Date(now));
      this.ok();
    } catch (err) {
      this.fault('writing a failure', err);
    }
  }

  /** Forgets the stored failures of an address (after clear). */
  async persistClear(ip: string): Promise<void> {
    if (!this.store) return;
    try {
      await this.store.clearLoginFailures(ip);
      this.ok();
    } catch (err) {
      this.fault('clearing the stored failures', err);
    }
  }

  /** Deletes stored failures older than the window. */
  async purge(now = Date.now()): Promise<void> {
    if (!this.store) return;
    try {
      await this.store.purgeLoginFailures(new Date(now - this.windowMs));
      this.ok();
    } catch (err) {
      this.fault('purging old failures', err);
    }
  }

  /** The mode for /health: re-checks the store when the last check is older than a few seconds. */
  async status(now = Date.now()): Promise<LimiterMode> {
    if (this.store && now - this.lastProbe >= PROBE_EVERY_MS) {
      this.lastProbe = now;
      try {
        await this.store.probeLoginAttempts();
        this.ok();
      } catch (err) {
        this.fault('probing the store', err);
      }
    }
    return this.mode;
  }
}
