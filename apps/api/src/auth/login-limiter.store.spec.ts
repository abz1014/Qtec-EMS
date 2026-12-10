import { LoginAttemptStore, LoginLimiter } from './login-limiter';

const MIN = 60_000;

/** An in-memory stand-in of the store, with a switch that makes every call fail like a missing table. */
class FakeStore implements LoginAttemptStore {
  rows: { key: string; at: number }[] = [];
  broken = false;
  private guard(): void {
    if (this.broken) throw new Error('relation "app.login_attempt" does not exist');
  }
  async probeLoginAttempts(): Promise<void> {
    this.guard();
  }
  async listLoginFailures(key: string, since: Date): Promise<Date[]> {
    this.guard();
    return this.rows
      .filter((r) => r.key === key && r.at >= since.getTime())
      .map((r) => new Date(r.at));
  }
  async addLoginFailure(key: string, at: Date): Promise<void> {
    this.guard();
    this.rows.push({ key, at: at.getTime() });
  }
  async clearLoginFailures(key: string): Promise<void> {
    this.guard();
    this.rows = this.rows.filter((r) => r.key !== key);
  }
  async purgeLoginFailures(before: Date): Promise<number> {
    this.guard();
    const n = this.rows.length;
    this.rows = this.rows.filter((r) => r.at >= before.getTime());
    return n - this.rows.length;
  }
}

const log = () => ({ error: jest.fn(), log: jest.fn() });

async function fail(l: LoginLimiter, ip: string, now: number): Promise<void> {
  await l.hydrate(ip, now);
  l.recordFailure(ip, now);
  await l.persistFailure(ip, now);
}

describe('LoginLimiter with a store', () => {
  it('counts survive a restart (a new limiter on the same store keeps blocking)', async () => {
    const store = new FakeStore();
    const t = 1_000_000;
    const a = new LoginLimiter(3, 15 * MIN, store, log());
    for (let i = 0; i < 3; i++) await fail(a, '9.9.9.9', t + i);
    expect(a.isBlocked('9.9.9.9', t + 10)).toBe(true);

    const b = new LoginLimiter(3, 15 * MIN, store, log()); // the restart
    expect(b.isBlocked('9.9.9.9', t + 20)).toBe(false); // nothing loaded yet
    await b.hydrate('9.9.9.9', t + 20);
    expect(b.isBlocked('9.9.9.9', t + 20)).toBe(true);
    expect(b.isBlocked('8.8.8.8', t + 20)).toBe(false);
    expect(b.mode).toBe('db');
  });

  it('two parallel first attempts from one address load the stored failures once', async () => {
    const store = new FakeStore();
    const t = 2_000_000;
    store.rows.push({ key: 'p', at: t - 1000 }, { key: 'p', at: t - 500 });
    const list = jest.spyOn(store, 'listLoginFailures');
    const l = new LoginLimiter(3, 15 * MIN, store, log());
    await Promise.all([l.hydrate('p', t), l.hydrate('p', t)]);
    expect(list).toHaveBeenCalledTimes(1);
    l.recordFailure('p', t); // 2 stored + 1 new = 3, not 4 or 6
    expect(l.isBlocked('p', t)).toBe(true);
    l.clear('p');
    store.rows = [{ key: 'p', at: t - 1000 }];
    await l.hydrate('p', t); // already loaded: no second read
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('stored failures older than the window do not count, and a success clears the key', async () => {
    const store = new FakeStore();
    const t = 5_000_000;
    store.rows.push({ key: 'a', at: t - 16 * MIN }, { key: 'a', at: t - 1 * MIN });
    const l = new LoginLimiter(2, 15 * MIN, store, log());
    await l.hydrate('a', t);
    expect(l.isBlocked('a', t)).toBe(false); // one failure inside the window
    l.recordFailure('a', t);
    expect(l.isBlocked('a', t)).toBe(true);
    l.clear('a');
    await l.persistClear('a');
    expect(store.rows.filter((r) => r.key === 'a')).toEqual([]);
  });

  it('with the store failing it still enforces from memory, logs once a minute and reports memory', async () => {
    const store = new FakeStore();
    store.broken = true;
    const lg = log();
    const l = new LoginLimiter(3, 15 * MIN, store, lg);
    const realNow = Date.now;
    let now = 10_000_000;
    Date.now = () => now;
    try {
      for (let i = 0; i < 3; i++) {
        await fail(l, '7.7.7.7', now);
        now += 1_000;
      }
      expect(l.isBlocked('7.7.7.7', now)).toBe(true); // lockout still holds
      expect(l.isBlocked('6.6.6.6', now)).toBe(false); // and it does not refuse everyone
      expect(l.mode).toBe('memory');
      expect(await l.status(now)).toBe('memory');
      expect(lg.error).toHaveBeenCalledTimes(1); // many faults inside one minute, one error line
      now += 61_000;
      await l.persistFailure('7.7.7.7', now);
      expect(lg.error).toHaveBeenCalledTimes(2);
    } finally {
      Date.now = realNow;
    }
  });

  it('goes back to db mode when the store works again', async () => {
    const store = new FakeStore();
    store.broken = true;
    const l = new LoginLimiter(3, 15 * MIN, store, log());
    expect(await l.status(20_000)).toBe('memory');
    store.broken = false;
    expect(await l.status(20_000 + 11_000)).toBe('db');
    await l.hydrate('1.2.3.4'); // an address that failed to load earlier loads now
    expect(l.mode).toBe('db');
  });

  it('without a store the mode is memory and nothing is stored', async () => {
    const l = new LoginLimiter(2, MIN);
    expect(l.mode).toBe('memory');
    await l.hydrate('x');
    await l.persistFailure('x');
    await l.purge();
    expect(await l.status()).toBe('memory');
  });
});
