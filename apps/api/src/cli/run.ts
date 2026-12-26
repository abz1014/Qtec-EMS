import { readFileSync } from 'node:fs';
import {
  MDI_MAX_KW,
  NewPasswordSchema,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH_FLOOR,
  ROLES,
  USERNAME_PATTERN,
  type AuditAction,
} from '@qtech-ems/contracts';
import { AppDbService } from '../app-db/app-db.service';
import { DuplicateError, Role, type AppRepositorySet } from '../app-db/app.repositories';
import { MssqlAppDb } from '../app-db/mssql-app-db';
import { MssqlAppRepositories } from '../app-db/mssql-app.repositories';
import { MssqlW5DemandRetireRepository } from '../app-db/mssql-w5-retire.repositories';
import { MssqlSecurityRepository } from '../app-db/mssql-security.repositories';
import { MssqlSystemSettingRepository } from '../app-db/mssql-system-setting.repositories';
import { PgAppRepositories } from '../app-db/pg-app.repositories';
import { PgSecurityRepository } from '../app-db/pg-security.repositories';
import { PgSystemSettingRepository } from '../app-db/pg-system-setting.repositories';
import type { SecurityRepository } from '../app-db/security.repositories';
import type { SystemSettingRepository } from '../app-db/system-setting.repositories';
import { PgW5DemandRetireRepository } from '../app-db/pg-w5-retire.repositories';
import {
  W5BackupMissingError,
  type W5DemandRetireRepository,
} from '../app-db/w5-retire.repositories';
import { retireW5Demand, revertW5Demand } from '../alarms/w5-demand-retire';
import { AuditService } from '../auth/audit.service';
import { PasswordPolicyService } from '../auth/password-policy.service';
import { PasswordService } from '../auth/password.service';
import type { AppConfig } from '../config';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { SettingsService } from '../settings/settings.service';
import { SystemSettingsService } from '../settings/system-settings.service';
import { commissioningCommand } from './commissioning';
import { correctUnitCommand } from './unit-correction';

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
  /** Prompt for a secret without echoing it. */
  readPassword(prompt: string): Promise<string>;
}

export const USAGE = `Q-Tech EMS admin CLI (reads DATABASE_URL; DB_ENGINE=mssql for SQL Server)

  users add <username> --role <viewer|operator|engineer|admin> [--display-name <name>]
  users set-password <username>
  users unlock <username>
  users list
  hierarchy import <file.json> --site <siteId> [--revision <n>]
  settings set --site <siteId> [--emission-factor <kgCO2e per kWh>] [--contract-mdi <kW>]
  alarms retire-w5-demand [--revert]
  commissioning render <report.json> [--pdf <file>] [--xlsx <file>] [--force]
  counters correct-unit --meter <deviceId> --counter <key> [--apply ...]

hierarchy import replaces the site's hierarchy with the document in the file (the file's siteId
is overridden by --site). Without --revision it replaces whatever revision is current. The
document is validated exactly as PUT /hierarchy validates it, and the save is audited as "cli".

alarms retire-w5-demand (run once after migration 0013) turns the W5 demand rule of every site into a document
rule, or merges it into the site's document demand rule. The lower setpoint wins when both are enabled; no alarm
that was off becomes active, and a disabled document is enabled only to carry an enabled W5 setpoint, which was
already alarming. The engine picks up the converted rule within 5 minutes (REBUILD_MS), with no restart. It is audited as "alarm_rule_migrate" and safe to run again. With --revert (run it before
"apply-migrations down 1") a setpoint edited after the conversion is copied back into the backup; alarms of a
merged rule that were closed with "rule removed" stay closed.

counters correct-unit corrects, once, the history of a counter the collector holds because its unit or scale
changed, and releases the counter. It is a dry run unless --apply is given with --confirm-meter, --confirm-factor
and --reason. It needs the database owner login (PostgreSQL only). Take a backup first; see db/README.md.

The password is read from an interactive prompt, or from the first line of the file named by
EMS_ADMIN_PASSWORD_FILE. It is never accepted on the command line.`;

/** The repositories of the configured engine (DB_ENGINE, default postgres), and how to close them. */
interface CliDb {
  repos: AppRepositorySet;
  retire: W5DemandRetireRepository;
  security: SecurityRepository;
  systemSettings: SystemSettingRepository;
  close(): Promise<void>;
}

function openDb(env: NodeJS.ProcessEnv, databaseUrl: string): CliDb {
  const engine = env.DB_ENGINE?.trim().toLowerCase() || 'postgres';
  if (engine === 'mssql') {
    const db = new MssqlAppDb(databaseUrl);
    return {
      repos: new MssqlAppRepositories(db),
      retire: new MssqlW5DemandRetireRepository(db),
      security: new MssqlSecurityRepository(db),
      systemSettings: new MssqlSystemSettingRepository(db),
      close: () => db.onModuleDestroy(),
    };
  }
  if (engine !== 'postgres') throw new Error(`DB_ENGINE "${engine}" is not supported`);
  const db = new AppDbService({ databaseUrl } as AppConfig);
  return {
    repos: new PgAppRepositories(db),
    retire: new PgW5DemandRetireRepository(db),
    security: new PgSecurityRepository(db),
    systemSettings: new PgSystemSettingRepository(db),
    close: () => db.onModuleDestroy(),
  };
}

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
  // hard bounds only; the password policy (current minimum, deny list, reuse) is applied by the caller
  if (!NewPasswordSchema.safeParse(password).success) {
    throw new Error(
      `password must be ${PASSWORD_MIN_LENGTH_FLOOR}-${PASSWORD_MAX_LENGTH} characters`,
    );
  }
  return password;
}

/** Runs the CLI; returns the process exit code. Never prints passwords or hashes. */
export async function runCli(argv: string[], env: NodeJS.ProcessEnv, io: CliIo): Promise<number> {
  if (argv.some((a) => /^--?pass(word)?(=|$)/i.test(a))) {
    io.err('Passwords are never accepted on the command line.');
    return 2;
  }
  if (argv[0] === 'commissioning') return commissioningCommand(argv.slice(1), io);
  // --apply takes no value, so it is taken out before the flags are paired with theirs
  const { positional, flags } = parseFlags(argv.filter((a) => a !== '--apply'));
  const [group, action, username] = positional;
  if (group === 'hierarchy' && action === 'import') {
    return importHierarchy(positional[2], flags, env, io);
  }
  if (group === 'settings' && action === 'set') {
    return setSettings(flags, env, io);
  }
  if (group === 'counters' && action === 'correct-unit') {
    return correctUnitCommand(flags, argv.includes('--apply'), env, io);
  }
  if (group === 'alarms' && action === 'retire-w5-demand') {
    return retireDemand(flags, env, io);
  }
  if (group !== 'users' || !['add', 'set-password', 'unlock', 'list'].includes(action ?? '')) {
    io.err(USAGE);
    return 2;
  }
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    io.err('DATABASE_URL is required');
    return 2;
  }

  let db: CliDb;
  try {
    db = openDb(env, databaseUrl);
  } catch (err) {
    io.err((err as Error).message);
    return 2;
  }
  const repos = db.repos;
  const passwords = new PasswordService();
  // the same policy as the API (current minimum length with its floor, deny list, reuse of the last N)
  const policy = new PasswordPolicyService(
    new SystemSettingsService(db.systemSettings, new AuditService(repos.audit)),
    db.security,
    passwords,
  );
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
      await policy.assertAllowed(password);
      try {
        const passwordHash = await passwords.hash(password);
        const created = await repos.users.create({
          username,
          displayName,
          role: role as Role,
          passwordHash,
        });
        await policy.remember(created.id, passwordHash);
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
    // as the API: the change and its audit row are written together, under the account lock
    const event = (action: AuditAction, detail: Record<string, unknown>) => ({
      action,
      actorId: null,
      actorName: `cli:${osUser}`,
      targetType: 'user',
      targetId: user.id,
      detail,
      ip: null,
    });
    if (action === 'unlock') {
      await repos.users.unlock(user.id, {
        actorId: null,
        audit: () => event('user_update', { unlock: true, via: 'cli' }),
      });
      io.out(`unlocked "${username}"`);
      return 0;
    }
    // set-password: also revokes the user's sessions
    const password = await obtainPassword(env, io, true);
    await policy.assertAllowed(password, user);
    const passwordHash = await passwords.hash(password);
    const revoked = await repos.users.resetPassword(user.id, passwordHash, {
      actorId: null,
      audit: (sessionsRevoked) => event('user_password_reset', { sessionsRevoked, via: 'cli' }),
    });
    if (revoked === null) {
      io.err(`user "${username}" not found`);
      return 1;
    }
    await policy.remember(user.id, passwordHash);
    io.out(`password changed for "${username}"; sessions revoked`);
    return 0;
  } catch (err) {
    io.err((err as Error).message);
    return 1;
  } finally {
    await db.close();
  }
}

async function importHierarchy(
  file: string | undefined,
  flags: Map<string, string>,
  env: NodeJS.ProcessEnv,
  io: CliIo,
): Promise<number> {
  const siteId = flags.get('site')?.trim();
  if (!file || !siteId) {
    io.err('usage: hierarchy import <file.json> --site <siteId> [--revision <n>]');
    return 2;
  }
  const revFlag = flags.get('revision');
  if (revFlag !== undefined && !/^\d+$/.test(revFlag)) {
    io.err('--revision must be a non-negative integer');
    return 2;
  }
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    io.err('DATABASE_URL is required');
    return 2;
  }
  let doc: { siteId?: unknown; nodes?: unknown };
  try {
    doc = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    io.err(`cannot read ${file}: ${(err as Error).message}`);
    return 1;
  }
  let db: CliDb;
  try {
    db = openDb(env, databaseUrl);
  } catch (err) {
    io.err((err as Error).message);
    return 2;
  }
  const repos = db.repos;
  const service = new HierarchyService(repos.hierarchy, repos.audit);
  try {
    await service.resolveSite(siteId);
    const expected = revFlag !== undefined ? Number(revFlag) : (await service.get(siteId)).revision;
    const saved = await service.save({ ...doc, siteId }, expected, { id: 'cli', username: 'cli' });
    io.out(
      `imported ${saved.nodes.length} nodes into site "${siteId}" (revision ${saved.revision})`,
    );
    if (saved.unassigned.length > 0) {
      io.out(
        `${saved.unassigned.length} enabled device(s) are not placed: ${saved.unassigned.map((d) => d.id).join(', ')}`,
      );
    }
    return 0;
  } catch (err) {
    const e = err as {
      message?: string;
      getResponse?: () => { details?: { issues?: { message: string }[] } };
    };
    io.err(e.message ?? String(err));
    const issues = e.getResponse?.()?.details?.issues;
    for (const i of issues ?? []) io.err(`  - ${i.message}`);
    return 1;
  } finally {
    await db.close();
  }
}

/** Positive number, or undefined when the flag is absent; null when present but invalid. */
function numberFlag(flags: Map<string, string>, name: string): number | undefined | null {
  if (!flags.has(name)) return undefined;
  const n = Number(flags.get(name));
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function setSettings(
  flags: Map<string, string>,
  env: NodeJS.ProcessEnv,
  io: CliIo,
): Promise<number> {
  const siteId = flags.get('site')?.trim();
  const ef = numberFlag(flags, 'emission-factor');
  const mdi = numberFlag(flags, 'contract-mdi');
  if (!siteId || ef === null || mdi === null || (ef === undefined && mdi === undefined)) {
    io.err(
      'usage: settings set --site <siteId> [--emission-factor <kgCO2e per kWh>] [--contract-mdi <kW>] (positive numbers)',
    );
    return 2;
  }
  if (mdi !== undefined && mdi > MDI_MAX_KW) {
    io.err(`--contract-mdi must be at most ${MDI_MAX_KW} kW`);
    return 2;
  }
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    io.err('DATABASE_URL is required');
    return 2;
  }
  let db: CliDb;
  try {
    db = openDb(env, databaseUrl);
  } catch (err) {
    io.err((err as Error).message);
    return 2;
  }
  const repos = db.repos;
  const service = new SettingsService(
    repos.settings,
    new HierarchyService(repos.hierarchy, repos.audit),
  );
  const actor = `cli:${(env.USERNAME ?? env.USER ?? 'unknown').slice(0, 40)}`;
  try {
    const patch = {
      ...(ef !== undefined && { emissionFactorKgPerKwh: ef }),
      ...(mdi !== undefined && { contractMdiKw: mdi }),
    };
    const before = await service.getSite(siteId);
    const saved = await service.updateSite(siteId, patch, actor);
    try {
      await repos.audit.record({
        action: 'settings_update',
        actorId: null,
        actorName: actor,
        targetType: 'site',
        targetId: saved.siteId,
        detail: {
          ...patch,
          previous: Object.fromEntries(
            Object.keys(patch).map((k) => [k, before[k as keyof typeof patch]]),
          ),
          via: 'cli',
        },
        ip: null,
      });
    } catch {
      /* the audit table may be unreachable; the change itself already succeeded */
    }
    io.out(
      `site "${saved.siteId}": emission factor ${saved.emissionFactorKgPerKwh ?? 'not set'} kgCO2e/kWh, contract MDI ${saved.contractMdiKw ?? 'not set'} kW`,
    );
    return 0;
  } catch (err) {
    io.err((err as Error).message);
    return 1;
  } finally {
    await db.close();
  }
}

async function retireDemand(
  flags: Map<string, string>,
  env: NodeJS.ProcessEnv,
  io: CliIo,
): Promise<number> {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    io.err('DATABASE_URL is required');
    return 2;
  }
  let db: CliDb;
  try {
    db = openDb(env, databaseUrl);
  } catch (err) {
    io.err((err as Error).message);
    return 2;
  }
  try {
    if (flags.has('revert')) {
      const n = await revertW5Demand(db.retire);
      io.out(
        `reverted setpoints of ${n} converted demand rule(s); run "down 1" of migration 0013 next`,
      );
      return 0;
    }
    const osUser = (env.USERNAME ?? env.USER ?? 'unknown').slice(0, 40);
    const report = await retireW5Demand(db.retire, { actorName: `cli:${osUser}` });
    for (const s of report.sites) {
      if (!s.ok) io.err(`site "${s.siteId}" left unconverted: ${s.error}`);
      else
        for (const r of s.rules)
          io.out(`site "${s.siteId}": ${r.action} ${r.w5RuleId} -> ${r.ruleId}`);
    }
    io.out(
      `${report.converted} converted, ${report.merged} merged, ${report.failed} site(s) failed`,
    );
    return report.failed > 0 ? 1 : 0;
  } catch (err) {
    io.err(err instanceof W5BackupMissingError ? err.message : (err as Error).message);
    return 1;
  } finally {
    await db.close();
  }
}
