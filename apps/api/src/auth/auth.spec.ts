import { LoginLimiter } from './login-limiter';
import { PasswordService } from './password.service';
import { hashToken } from './auth.service';
import { PERMISSIONS, ROUTE_ACCESS, minimumRoleFor, roleAtLeast } from '@qtech-ems/contracts';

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

  it('verifies in well under the 300 ms login budget', async () => {
    const h = await svc.hash('timing check');
    await svc.verify(h, 'timing check'); // warm up
    const t0 = Date.now();
    await svc.verify(h, 'timing check');
    expect(Date.now() - t0).toBeLessThan(300);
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
  it('only /health, /auth/login and the signed-out probe /auth/session are public', () => {
    const open = Object.entries(ROUTE_ACCESS)
      .filter(([, a]) => a === 'public')
      .map(([k]) => k)
      .sort();
    expect(open).toEqual(['GET /auth/session', 'GET /health', 'POST /auth/login']);
  });
  it('role ordering and minimums', () => {
    expect(roleAtLeast('admin', 'viewer')).toBe(true);
    expect(roleAtLeast('operator', 'engineer')).toBe(false);
    expect(minimumRoleFor('users.manage')).toBe(PERMISSIONS['users.manage']);
    expect(minimumRoleFor('public')).toBeNull();
  });
});
