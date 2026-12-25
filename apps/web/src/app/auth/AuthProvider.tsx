import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  hasPermission,
  type MeResponse,
  type Permission,
  type Role,
  type LoginRequest,
} from '@qtech-ems/contracts';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Outlet } from 'react-router-dom';
import { Button } from '@/design';
import { ApiError, api, onUnauthorized } from '@/shared/api/client';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';

export const ME_KEY = ['auth', 'me'] as const;

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated';

export interface AuthState {
  status: AuthStatus;
  /** True after the user chose Sign out: the next /login has no returnTo. */
  signedOut: boolean;
  me: MeResponse | null;
  role: Role | null;
  /** False in AUTH=off dev mode: every request acts as "dev" (engineer) and there is no sign-out. */
  authEnabled: boolean;
  can: (permission: Permission) => boolean;
  login: (body: LoginRequest) => Promise<MeResponse>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

/** Drops everything except the auth entry so the next user never sees the previous user's data. */
function dropData(qc: ReturnType<typeof useQueryClient>) {
  qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth' });
}

function SignOutFailed({ retry }: { retry: () => Promise<void> }) {
  return (
    <main className="grid min-h-full place-items-center bg-ground px-4 py-10">
      <div className="grid w-full max-w-[380px] justify-items-center gap-4 rounded-[var(--r-lg)] bg-surface p-7 shadow-[var(--sh)]">
        <p role="alert" className="m-0 text-center">
          You may still be signed in. Try again.
        </p>
        <Button variant="primary" onClick={() => void retry()}>
          Try again
        </Button>
      </div>
    </main>
  );
}

/**
 * Knows who is signed in (GET /auth/me). Any 401 (a REST call, or the /live reconnect probe) clears the
 * session here and RequireAuth then redirects to /login?returnTo=<current URL>.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery<MeResponse | null>({
    queryKey: ME_KEY,
    queryFn: async ({ signal }) => {
      try {
        return await api.me(signal);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    retry: false,
    staleTime: 60_000,
  });

  useEffect(() => {
    onUnauthorized(() => {
      qc.setQueryData(ME_KEY, null);
      dropData(qc);
    });
    return () => onUnauthorized(() => {});
  }, [qc]);

  const me = q.data ?? null;
  const [signedOut, setSignedOut] = useState(false);
  const login = useCallback(
    async (body: LoginRequest) => {
      const res = await api.login(body);
      setSignedOut(false);
      dropData(qc);
      qc.setQueryData(ME_KEY, res);
      return res;
    },
    [qc],
  );
  /** Sign out got no clear answer: the session may still be open on the server. */
  const [signOutFailed, setSignOutFailed] = useState(false);
  const once = useOneAtATime();
  const logout = useCallback(
    () =>
      once(async () => {
        setSignedOut(true);
        try {
          await api.logout();
        } catch (e) {
          // 401: there is no session to end any more
          if (!(e instanceof ApiError && e.status === 401)) return setSignOutFailed(true);
        }
        setSignOutFailed(false);
        qc.setQueryData(ME_KEY, null);
        dropData(qc);
      }),
    [qc, once],
  );

  const value = useMemo<AuthState>(() => {
    const role = me?.user.role ?? null;
    return {
      signedOut,
      status: q.isPending ? 'loading' : me ? 'authenticated' : 'unauthenticated',
      me,
      role,
      authEnabled: me?.authEnabled ?? true,
      can: (p) => (role ? hasPermission(role, p) : false),
      login,
      logout,
    };
  }, [me, q.isPending, signedOut, login, logout]);

  return (
    <AuthContext.Provider value={value}>
      {/* in place of the pages, so that no plant data stays behind it */}
      {signOutFailed && me ? <SignOutFailed retry={logout} /> : children}
    </AuthContext.Provider>
  );
}

/** Root route element: auth context for the login page and the app. */
export function AuthRoot() {
  return (
    <AuthProvider>
      <Outlet />
    </AuthProvider>
  );
}

export function useAuth(): AuthState {
  const v = useContext(AuthContext);
  if (!v) throw new Error('useAuth must be used inside <AuthProvider>');
  return v;
}

/** The auth state, or null outside an `AuthProvider` (shared panels that render with or without a session). */
export const useMaybeAuth = (): AuthState | null => useContext(AuthContext);

export const useCan = (permission: Permission): boolean => useAuth().can(permission);
