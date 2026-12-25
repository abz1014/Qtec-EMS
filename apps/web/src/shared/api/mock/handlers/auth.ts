import {
  CreateUserRequestSchema,
  SetPasswordRequestSchema,
  UpdateUserRequestSchema,
  ChangePasswordRequestSchema,
  LoginRequestSchema,
  PASSWORD_MIN_LENGTH_FLOOR,
  ROLES,
  permissionsForRole,
  type MeResponse,
  type Role,
  type SessionInfo,
  type UserDto,
} from '@qtech-ems/contracts';
import { json, type MockHandler } from './types';
import { isFixtureMode } from '../fixtureMode';

/**
 * Mock sign-in. Mock mode boots already signed in as an engineer.
 *   ?mockRole=viewer|operator|engineer|admin   boot as that role (remembered for the browser tab)
 *   ?mockAuth=out                              boot signed out
 *   VITE_MOCK_ROLE=admin                       default role for the build
 * Sign in with username viewer/operator/engineer/admin and password MOCK_PASSWORD; any other password is
 * rejected with the same message as an unknown user. Five failures lock the form like the real API.
 */
export const MOCK_PASSWORD = 'mock-password';
const ROLE_KEY = 'ems.mock.role';
const OUT_KEY = 'ems.mock.out';

let role: Role = 'engineer';

/** The mock user's role name, recorded as the person who acknowledged an alarm. */
export const currentMockRole = (): Role => role;
let signedIn = true;
let failures = 0;

const err = (status: number, message: string) =>
  json({ statusCode: status, error: status === 401 ? 'Unauthorized' : 'Error', message }, status);

const isRole = (v: unknown): v is Role => ROLES.includes(v as Role);

function store(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function initMockAuth(): void {
  const q = new URLSearchParams(location.search);
  const s = store();
  const wanted = q.get('mockRole') ?? s?.getItem(ROLE_KEY) ?? import.meta.env.VITE_MOCK_ROLE;
  role = isRole(wanted) ? wanted : 'engineer';
  if (q.get('mockRole') && isRole(wanted)) s?.setItem(ROLE_KEY, wanted);
  if (q.get('mockAuth') === 'out') s?.setItem(OUT_KEY, '1');
  else if (q.get('mockAuth') === 'in') s?.removeItem(OUT_KEY);
  signedIn = s?.getItem(OUT_KEY) !== '1';
}

/** The mock session's user (other mock handlers use it for ownership and role checks). */
export const mockUser = () => me().user;

const me = (): MeResponse => ({
  // Fixture mode shows the mockup's user ("DU" avatar), whatever the role.
  user: {
    id: `u-${role}`,
    username: role,
    displayName: isFixtureMode() ? 'Demo User' : `Mock ${role}`,
    role,
  },
  permissions: permissionsForRole(role),
  authEnabled: true,
});

const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const seedUsers = (): UserDto[] => [
  ...ROLES.map((r, i) => ({
    id: `u-${r}`,
    username: r,
    displayName: `Mock ${r}`,
    role: r,
    disabled: false,
    failedCount: 0,
    lockedUntil: null,
    passwordChangedAt: iso(now - (i + 3) * 86_400_000),
  })),
  {
    id: 'u-former',
    username: 'former.staff',
    displayName: 'Former Staff',
    role: 'viewer',
    disabled: true,
    failedCount: 0,
    lockedUntil: null,
    passwordChangedAt: iso(now - 90 * 86_400_000),
  },
];
let users = seedUsers();

/** Test helper: back to the seeded users. */
export function resetMockUsers(): void {
  users = seedUsers();
}
let sessions: SessionInfo[] = [
  {
    id: 's-current',
    createdAt: iso(now - 3_600_000),
    lastSeenAt: iso(now - 60_000),
    expiresAt: iso(now + 6 * 86_400_000),
    ip: '127.0.0.1',
    userAgent: 'Mock browser on this PC',
    current: true,
  },
  {
    id: 's-other',
    createdAt: iso(now - 26 * 3_600_000),
    lastSeenAt: iso(now - 5 * 3_600_000),
    expiresAt: iso(now + 5 * 86_400_000),
    ip: '192.168.1.40',
    userAgent: 'Mock browser on control-room PC',
    current: false,
  },
];

const noContent = () => new Response(null, { status: 204 });

export const authHandler: MockHandler = ({ path, method, body }) => {
  const isAuthPath = path.startsWith('/auth/') || path.startsWith('/users');
  if (path === '/health') return undefined;

  if (path === '/auth/login' && method === 'POST') {
    const parsed = LoginRequestSchema.safeParse(body);
    if (!parsed.success) return err(400, 'username and password are required');
    if (failures >= 5) return err(401, 'Too many attempts, try again later');
    const u = parsed.data.username.trim().toLowerCase();
    if (isRole(u) && parsed.data.password === MOCK_PASSWORD) {
      failures = 0;
      role = u;
      signedIn = true;
      store()?.removeItem(OUT_KEY);
      return json(me());
    }
    failures += 1;
    return err(401, 'Invalid username or password');
  }

  if (!signedIn) return err(401, 'Unauthorized');
  if (!isAuthPath) return undefined;

  if (path === '/auth/me' && method === 'GET') return json(me());
  if (path === '/auth/logout' && method === 'POST') {
    signedIn = false;
    store()?.setItem(OUT_KEY, '1');
    return noContent();
  }
  if (path === '/auth/sessions' && method === 'GET') return json(sessions);
  const revoke = /^\/auth\/sessions\/([^/]+)$/.exec(path);
  if (revoke && method === 'DELETE') {
    const id = decodeURIComponent(revoke[1]!);
    if (!sessions.some((s) => s.id === id)) return err(404, 'Session not found');
    sessions = sessions.filter((s) => s.id !== id);
    return noContent();
  }
  if (path === '/auth/password' && method === 'POST') {
    const p = ChangePasswordRequestSchema.safeParse(body);
    if (!p.success)
      return err(400, `New password must be at least ${PASSWORD_MIN_LENGTH_FLOOR} characters`);
    if (p.data.currentPassword !== MOCK_PASSWORD) return err(400, 'Current password is incorrect');
    sessions = sessions.filter((s) => s.current);
    return noContent();
  }

  if (path.startsWith('/users')) {
    if (role !== 'admin') return err(403, 'Forbidden');
    if (path === '/users' && method === 'GET') return json(users);
    if (path === '/users' && method === 'POST') {
      const p = CreateUserRequestSchema.safeParse(body);
      if (!p.success) return err(400, 'Invalid user');
      if (users.some((u) => u.username.toLowerCase() === p.data.username.toLowerCase()))
        return err(409, 'That username is already taken');
      const u: UserDto = {
        id: `u-${p.data.username}`,
        username: p.data.username,
        displayName: p.data.displayName,
        role: p.data.role,
        disabled: false,
        failedCount: 0,
        lockedUntil: null,
        passwordChangedAt: new Date().toISOString(),
      };
      users = [...users, u];
      return json(u, 201);
    }
    const m = /^\/users\/([^/]+)(\/password|\/sessions)?$/.exec(path);
    const target = m && users.find((u) => u.id === decodeURIComponent(m[1]!));
    if (!m || !target) return err(404, 'User not found');
    if (!m[2] && method === 'PATCH') {
      const p = UpdateUserRequestSchema.safeParse(body);
      if (!p.success) return err(400, 'Nothing to change');
      if (target.id === `u-${role}` && (p.data.role || p.data.disabled !== undefined))
        return err(400, 'You cannot change your own role or access');
      const { unlock, roleWas, disabledWas, ...rest } = p.data;
      if (
        (roleWas !== undefined && roleWas !== target.role) ||
        (disabledWas !== undefined && disabledWas !== target.disabled)
      )
        return err(
          409,
          'Someone changed this user after you opened this window. Nothing was saved. Close it and look again.',
        );
      const next: UserDto = {
        ...target,
        ...rest,
        ...(unlock ? { lockedUntil: null, failedCount: 0 } : {}),
      };
      users = users.map((u) => (u.id === target.id ? next : u));
      return json(next);
    }
    if (m[2] === '/password' && method === 'POST') {
      return SetPasswordRequestSchema.safeParse(body).success
        ? noContent()
        : err(400, `Password must be at least ${PASSWORD_MIN_LENGTH_FLOOR} characters`);
    }
    if (m[2] === '/sessions' && method === 'DELETE') return json({ revoked: 1 });
  }
  return undefined;
};
