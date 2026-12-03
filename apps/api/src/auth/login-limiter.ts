/** In-memory per-IP limiter for failed logins (sliding window). Resets on restart. */
export class LoginLimiter {
  private readonly failures = new Map<string, number[]>();

  constructor(
    public maxFailures = 20,
    public windowMs = 15 * 60_000,
  ) {}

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
    if (this.failures.size > 10_000) this.failures.clear(); // memory guard
  }

  clear(ip: string): void {
    this.failures.delete(ip);
  }
}
