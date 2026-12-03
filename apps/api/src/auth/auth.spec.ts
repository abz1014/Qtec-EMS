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
