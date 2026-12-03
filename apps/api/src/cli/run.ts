import { readFileSync } from 'node:fs';
import { NewPasswordSchema, ROLES, USERNAME_PATTERN, type AuditAction } from '@qtech-ems/contracts';
import { AppDbService } from '../app-db/app-db.service';
import { DuplicateError, Role } from '../app-db/app.repositories';
import { PgAppRepositories } from '../app-db/pg-app.repositories';
import { PasswordService } from '../auth/password.service';
import type { AppConfig } from '../config';

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
  /** Prompt for a secret without echoing it. */
  readPassword(prompt: string): Promise<string>;
}

export const USAGE = `Q-Tech EMS admin CLI (reads DATABASE_URL)

  users add <username> --role <viewer|operator|engineer|admin> [--display-name <name>]
  users set-password <username>
  users unlock <username>
  users list

The password is read from an interactive prompt, or from the first line of the file named by
EMS_ADMIN_PASSWORD_FILE. It is never accepted on the command line.`;

function parseFlags(args: string[]): { positional: string[]; flags: Map<string, string> } {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) flags.set(a.slice(2, eq), a.slice(eq + 1));
      else flags.set(a.slice(2), args[++i] ?? '');
    } else positional.push(a);
  }
  return { positional, flags };
}

async function obtainPassword(
  env: NodeJS.ProcessEnv,
  io: CliIo,
  confirm: boolean,
): Promise<string> {
  const file = env.EMS_ADMIN_PASSWORD_FILE?.trim();
  let password: string;
  if (file) {
    password = readFileSync(file, 'utf8').split(/\r?\n/)[0];
  } else {
    password = await io.readPassword('Password: ');
    if (confirm && (await io.readPassword('Repeat password: ')) !== password) {
      throw new Error('passwords do not match');
    }
  }
  const ok = NewPasswordSchema.safeParse(password);
  if (!ok.success) throw new Error(`password must be at least 10 characters`);
  return password;
}

/** Runs the CLI; returns the process exit code. Never prints passwords or hashes. */
export async function runCli(argv: string[], env: NodeJS.ProcessEnv, io: CliIo): Promise<number> {
  if (argv.some((a) => /^--?pass(word)?(=|$)/i.test(a))) {
    io.err('Passwords are never accepted on the command line.');
    return 2;
  }
  const { positional, flags } = parseFlags(argv);
  const [group, action, username] = positional;
  if (group !== 'users' || !['add', 'set-password', 'unlock', 'list'].includes(action ?? '')) {
    io.err(USAGE);
    return 2;
  }
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    io.err('DATABASE_URL is required');
    return 2;
  }

  const db = new AppDbService({ databaseUrl } as AppConfig);
  const repos = new PgAppRepositories(db);
  const passwords = new PasswordService();
  // CLI changes are accountable too: they are recorded with actor "cli:<OS user>". Best effort, like
  // the API's audit trail; never contains the password.
  const osUser = (env.USERNAME ?? env.USER ?? 'unknown').slice(0, 40);
  const audit = async (
    action: AuditAction,
    targetId: string | null,
    detail: Record<string, unknown>,
  ): Promise<void> => {
    try {
      await repos.audit.record({
        action,
        actorId: null,
        actorName: `cli:${osUser}`,
        targetType: 'user',
        targetId,
        detail,
        ip: null,
      });
    } catch {
      /* the audit table may be unreachable; the change itself already succeeded */
    }
  };
  try {
    if (action === 'list') {
      for (const u of await repos.users.list()) {
        io.out(`${u.username}\t${u.role}\t${u.disabled ? 'disabled' : 'active'}\t${u.displayName}`);
      }
      return 0;
    }
    if (!username || !USERNAME_PATTERN.test(username)) {
      io.err('A valid <username> is required (3-64 letters, digits, . _ -)');
      return 2;
    }
    if (action === 'add') {
      const role = flags.get('role') ?? '';
      if (!(ROLES as readonly string[]).includes(role)) {
        io.err(`--role must be one of: ${ROLES.join(', ')}`);
        return 2;
      }
      const password = await obtainPassword(env, io, true);
      const displayName = flags.get('display-name')?.trim() || username;
      if (displayName.length > 100) {
        io.err('--display-name must be at most 100 characters');
        return 2;
      }
      try {
        const created = await repos.users.create({
          username,
          displayName,
          role: role as Role,
          passwordHash: await passwords.hash(password),
        });
        await audit('user_create', created.id, { username, role, via: 'cli' });
      } catch (err) {
        if (err instanceof DuplicateError) {
          io.err(`user "${username}" already exists`);
          return 1;
        }
        throw err;
      }
      io.out(`created user "${username}" (${role})`);
      return 0;
    }

    const user = await repos.users.findByUsername(username);
    if (!user) {
      io.err(`user "${username}" not found`);
      return 1;
    }
    if (action === 'unlock') {
      await repos.users.recordSuccess(user.id);
      await audit('user_update', user.id, { unlock: true, via: 'cli' });
      io.out(`unlocked "${username}"`);
      return 0;
    }
    // set-password: also revokes the user's sessions
    const password = await obtainPassword(env, io, true);
    await repos.users.setPassword(user.id, await passwords.hash(password));
    const revoked = await repos.sessions.deleteForUser(user.id);
    await audit('user_password_reset', user.id, { sessionsRevoked: revoked, via: 'cli' });
    io.out(`password changed for "${username}"; sessions revoked`);
    return 0;
  } catch (err) {
    io.err((err as Error).message);
    return 1;
  } finally {
    await db.onModuleDestroy();
  }
}
