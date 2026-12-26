import { MssqlUserRepository } from './mssql-app.repositories';

/** SQL Server is frozen: an audit row that cannot be written never turned a saved change into a failure. */
describe('MssqlUserRepository when the audit row cannot be written', () => {
  const db = {
    query: async () => [],
    execute: async (text: string) => {
      if (text.includes('audit_event')) throw new Error('no audit');
      return 1;
    },
  };
  const users = new MssqlUserRepository(db as never);
  const audit = () => ({
    action: 'user_update',
    actorId: null,
    actorName: 'cli:tester',
    targetType: 'user',
    targetId: 'u1',
    ip: null,
  });

  it('a password set or an unlock still succeeds', async () => {
    await expect(users.resetPassword('u1', 'hash', { actorId: null, audit })).resolves.toBe(1);
    await expect(users.unlock('u1', { actorId: null, audit })).resolves.toBeUndefined();
    await expect(users.revokeSessions('u1', { actorId: null, audit })).resolves.toBe(1);
  });
});
