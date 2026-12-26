import { verify as argon2Verify } from '@node-rs/argon2';
import { LoginLimiter } from './login-limiter';
import { PasswordService } from './password.service';
import { AuthService, hashToken } from './auth.service';
import { PERMISSIONS, ROUTE_ACCESS, minimumRoleFor, roleAtLeast } from '@qtech-ems/contracts';

/** CPU time (all threads of this process) and duration of one call, in ms. */
async function cost(f: () => Promise<unknown>): Promise<{ cpu: number; wall: number }> {
  const c0 = process.cpuUsage();
  const t0 = performance.now();
  await f();
  const wall = performance.now() - t0;
  const c = process.cpuUsage(c0);
  return { cpu: (c.user + c.system) / 1000, wall };
}

describe('LoginLimiter', () => {
  it('blocks after the max failures and forgets them after the window', () => {
    const l = new LoginLimiter(3, 1000);
    for (let i = 0; i < 3; i++) l.recordFailure('1.2.3.4', 0);
    expect(l.isBlocked('1.2.3.4', 500)).toBe(true);
    expect(l.isBlocked('5.6.7.8', 500)).toBe(false);
    expect(l.isBlocked('1.2.3.4', 1001)).toBe(false);
    l.recordFailure('9.9.9.9', 0);
    l.clear('9.9.9.9');
    expect(l.isBlocked('9.9.9.9', 1)).toBe(false);
  });
});

describe('PasswordService', () => {
  const svc = new PasswordService();
  it('hashes with argon2id and verifies', async () => {
    const h = await svc.hash('correct horse');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(await svc.verify(h, 'correct horse')).toBe(true);
    expect(await svc.verify(h, 'wrong')).toBe(false);
    expect(await svc.verify('not-a-hash', 'x')).toBe(false);
  });

  it('uses the strengthened parameters and still accepts library-default hashes', async () => {
    expect(await svc.hash('x'.repeat(12))).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    const { hash } = await import('@node-rs/argon2');
    const legacy = await hash('legacy password');
    expect(legacy).toMatch(/m=19456,t=2,p=1/);
    expect(await svc.verify(legacy, 'legacy password')).toBe(true);
  });

  // The wall clock of one call failed on a busy PC. Two load-independent measures instead: the CPU time the check
  // itself takes (argon2 with 1 lane: the same as its duration on an idle PC), and, for waiting that costs no CPU,
  // its duration next to the bare library call on the same hash. The minimum of 5 drops interruptions.
  it('verifies in well under the 300 ms login budget', async () => {
    const h = await svc.hash('timing check');
    await svc.verify(h, 'timing check'); // warm up
    const cpu: number[] = [];
    const wall: number[] = [];
    const bare: number[] = [];
    for (let i = 0; i < 5; i++) {
      bare.push((await cost(() => argon2Verify(h, 'timing check'))).wall);
      const c = await cost(() => svc.verify(h, 'timing check'));
      cpu.push(c.cpu);
      wall.push(c.wall);
    }
    expect(Math.min(...cpu)).toBeLessThan(300);
    expect(Math.min(...wall)).toBeLessThan(Math.min(...bare) * 1.5 + 50);
  });
});

/** An unknown or locked account must cost as much as a wrong password, or the answer time names the accounts. */
describe('AuthService.login timing', () => {
  const passwords = new PasswordService();

  it('unknown and locked accounts cost as much CPU and time as a wrong password', async () => {
    const user = {
      id: 'u1',
      username: 'known',
      passwordHash: await passwords.hash('the right password'),
      lockedUntil: null as Date | null,
      failedCount: 0,
    };
    const lockedUser = () => ({ ...user, id: 'u2', lockedUntil: new Date(Date.now() + 60_000) });
    const users = {
      findByUsername: async (name: string) =>
        name === 'known' ? user : name === 'locked' ? lockedUser() : null,
      findById: async (id: string) => (id === 'u2' ? lockedUser() : user),
      revocationMark: () => 0,
      recordFailure: async () => 1,
    };
    const store = { listLoginFailures: async () => [], addLoginFailure: async () => undefined };
    const auth = new AuthService(
      users as never,
      {} as never,
      passwords,
      {} as never,
      { get: async () => 5 } as never,
      {} as never,
      store as never,
    );
    const login = async (name: string) => {
      const r = await auth.login(name, 'a wrong password', name, null);
      expect(r.ok).toBe(false);
    };
    await login('nobody'); // warm up: the first one also makes the dummy hash
    const total = { known: 0, nobody: 0, locked: 0 };
    const fastest = { known: Infinity, nobody: Infinity, locked: Infinity };
    for (let i = 0; i < 5; i++)
      for (const name of ['known', 'nobody', 'locked'] as const) {
        const c = await cost(() => login(name));
        total[name] += c.cpu;
        fastest[name] = Math.min(fastest[name], c.wall);
      }

    for (const other of [total.nobody, total.locked]) {
      expect(other / total.known).toBeGreaterThan(0.5);
      expect(other / total.known).toBeLessThan(2);
    }
    // waiting costs no CPU: compare the real times too
    const times = Object.values(fastest);
    expect(Math.max(...times)).toBeLessThan(Math.min(...times) * 1.5 + 50);
  });
});

describe('hashToken', () => {
  it('is lowercase hex sha256', () => {
    expect(hashToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('permissions.ts', () => {
  it('only /health and /auth/login are public', () => {
    const open = Object.entries(ROUTE_ACCESS)
      .filter(([, a]) => a === 'public')
      .map(([k]) => k)
      .sort();
    expect(open).toEqual(['GET /health', 'POST /auth/login']);
  });
  it('role ordering and minimums', () => {
    expect(roleAtLeast('admin', 'viewer')).toBe(true);
    expect(roleAtLeast('operator', 'engineer')).toBe(false);
    expect(minimumRoleFor('users.manage')).toBe(PERMISSIONS['users.manage']);
    expect(minimumRoleFor('public')).toBeNull();
  });
});
