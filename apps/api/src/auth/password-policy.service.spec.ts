import { BadRequestException, Logger } from '@nestjs/common';
import {
  commonPasswords,
  HISTORY_UNAVAILABLE_MESSAGE,
  PasswordHistoryUnavailableError,
  PasswordPolicyService,
} from './password-policy.service';
import { PasswordService } from './password.service';

const passwords = new PasswordService();

function make(settings: { min?: number; history?: number }, stored: string[] = []) {
  const repo = {
    recentPasswordHashes: jest.fn(async (_id: string, n: number) => stored.slice(0, n)),
    addPasswordHash: jest.fn(async (_id: string, h: string) => void stored.unshift(h)),
  };
  const get = async (k: string) =>
    k === 'password_min_length' ? (settings.min ?? 10) : (settings.history ?? 0);
  const svc = new PasswordPolicyService({ get } as never, repo as never, passwords);
  return { svc, repo, stored };
}

const message = async (p: Promise<void>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    return (e as Error).message;
  }
  return '';
};

describe('PasswordPolicyService', () => {
  it('the deny list file loads, is lower case and has no short or comment lines', () => {
    const list = commonPasswords();
    expect(list.size).toBeGreaterThan(200);
    expect(list.has('password123')).toBe(true);
    expect(
      [...list].every((p) => p === p.toLowerCase() && p.length >= 8 && !p.startsWith('#')),
    ).toBe(true);
  });

  it('refuses a password shorter than password_min_length, with the number in the message', async () => {
    const { svc } = make({ min: 12 });
    expect(await message(svc.assertAllowed('Zx9!kQ-4mPw'))).toBe(
      'Password must be at least 12 characters',
    );
    await expect(svc.assertAllowed('Zx9!kQ-4mPwT')).resolves.toBeUndefined();
  });

  it('accepts the lowest allowed length when the setting says 8', async () => {
    const { svc } = make({ min: 8 });
    await expect(svc.assertAllowed('Zx9!kQ-4')).resolves.toBeUndefined();
  });

  it('refuses a deny-list password in any letter case', async () => {
    const { svc } = make({ min: 8 });
    expect(await message(svc.assertAllowed('PassWord123'))).toMatch(/too common/);
    expect(await message(svc.assertAllowed('qwertyuiop'))).toMatch(/too common/);
  });

  it('refuses reuse of the current password and of the last N stored ones', async () => {
    const h = async (p: string) => passwords.hash(p);
    const [p1, p2, p3] = ['Alpha-Bravo-111', 'Charlie-Delta-222', 'Echo-Foxtrot-333'];
    const stored = [await h(p3), await h(p2), await h(p1)]; // newest first; p3 is current
    const { svc } = make({ history: 2 }, stored);
    const subject = { id: 'u1', passwordHash: stored[0]! };
    expect(await message(svc.assertAllowed(p3, subject))).toMatch(/last 2 passwords/);
    expect(await message(svc.assertAllowed(p2, subject))).toMatch(/last 2 passwords/);
    await expect(svc.assertAllowed(p1, subject)).resolves.toBeUndefined(); // older than the last 2
    await expect(svc.assertAllowed('Golf-Hotel-444', subject)).resolves.toBeUndefined();
  });

  it('counts the current hash even when the history table does not hold it yet', async () => {
    const current = await passwords.hash('Current-Pass-555');
    const { svc } = make({ history: 1 }, []);
    expect(
      await message(svc.assertAllowed('Current-Pass-555', { id: 'u', passwordHash: current })),
    ).toMatch(/last 1 passwords/);
  });

  it('history 0 turns the rule off, and a new user (no subject) skips it', async () => {
    const current = await passwords.hash('Current-Pass-555');
    const off = make({ history: 0 });
    await expect(
      off.svc.assertAllowed('Current-Pass-555', { id: 'u', passwordHash: current }),
    ).resolves.toBeUndefined();
    expect(off.repo.recentPasswordHashes).not.toHaveBeenCalled();
    const on = make({ history: 5 });
    await expect(on.svc.assertAllowed('Brand-New-Pass-1')).resolves.toBeUndefined();
  });

  it('fails closed: an unreadable history refuses the change with the plain message and logs no secrets', async () => {
    const { svc, repo } = make({ history: 3 });
    repo.recentPasswordHashes.mockRejectedValue(new Error('connection lost'));
    const logged: string[] = [];
    jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation((m: unknown) => void logged.push(String(m)));
    const current = await passwords.hash('Old-Password-666');
    const err = await svc
      .assertAllowed('New-Password-777', { id: 'u', passwordHash: current })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PasswordHistoryUnavailableError);
    expect((err as PasswordHistoryUnavailableError).getStatus()).toBe(503);
    expect((err as Error).message).toBe(HISTORY_UNAVAILABLE_MESSAGE);
    expect((err as PasswordHistoryUnavailableError).reason).toBe('history_unavailable');
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('connection lost');
    expect(logged[0]).not.toContain('New-Password-777');
    expect(logged[0]).not.toContain(current);
    expect(repo.addPasswordHash).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  it('with the history rule off an unreadable history is never read, so nothing is refused', async () => {
    const { svc, repo } = make({ history: 0 });
    repo.recentPasswordHashes.mockRejectedValue(new Error('down'));
    const current = await passwords.hash('Old-Password-666');
    await expect(
      svc.assertAllowed('New-Password-777', { id: 'u', passwordHash: current }),
    ).resolves.toBeUndefined();
  });

  it('a failing history write after a change is logged and does not throw', async () => {
    const { svc, repo } = make({ history: 3 });
    repo.addPasswordHash.mockRejectedValue(new Error('no such table'));
    await expect(svc.remember('u', 'hash')).resolves.toBeUndefined();
  });

  it('throttles the log per kind and message: repeats are counted, a different error is logged at once', async () => {
    const { svc, repo } = make({ history: 3 });
    const logged: string[] = [];
    jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation((m: unknown) => void logged.push(String(m)));
    const current = await passwords.hash('Old-Password-666');
    const subject = { id: 'u', passwordHash: current };
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    repo.recentPasswordHashes.mockRejectedValue(new Error('conn A'));
    for (let i = 0; i < 3; i++) await svc.assertAllowed('New-Password-777', subject).catch(() => 0);
    expect(logged).toHaveLength(1);
    repo.recentPasswordHashes.mockRejectedValue(new Error('conn B'));
    await svc.assertAllowed('New-Password-777', subject).catch(() => 0);
    expect(logged).toHaveLength(2);
    expect(logged[1]).toContain('conn B');
    now += 61_000;
    repo.recentPasswordHashes.mockRejectedValue(new Error('conn A'));
    await svc.assertAllowed('New-Password-777', subject).catch(() => 0);
    expect(logged).toHaveLength(3);
    expect(logged[2]).toContain('(2 similar suppressed)');
    jest.restoreAllMocks();
  });
});
