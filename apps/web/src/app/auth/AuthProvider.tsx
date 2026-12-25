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
  useRef,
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

/**
 * A sign-out that got no answer is remembered for this tab, so that a reload does not open the app as if nothing
 * had happened. With storage blocked (some private windows) it works as without the reminder.
 */
const SIGN_OUT_KEY = 'ems.signOutFailed';
/** It holds the id of the user who pressed Sign out. */
const reminder = {
  get: (): string | null => {
    try {
      return sessionStorage.getItem(SIGN_OUT_KEY);
    } catch {
      return null;
    }
  },
  set: (userId: string | null): void => {
    try {
      if (userId === null) sessionStorage.removeItem(SIGN_OUT_KEY);
      else sessionStorage.setItem(SIGN_OUT_KEY, userId);
    } catch {
      /* blocked storage */
    }
  },
};

/** How long Sign out waits for the server before it counts as failed. */
const SIGN_OUT_WAIT_MS = 15_000;
/** Runs the calls of one Sign out. At the limit they are aborted: a late answer must not touch the cookie. */
const withinLimit = <T,>(run: (signal: AbortSignal) => Promise<T>) =>
  new Promise<T>((resolve, reject) => {
    const limit = new AbortController();
    const timer = setTimeout(() => {
      limit.abort();
      reject(new Error('no answer'));
    }, SIGN_OUT_WAIT_MS);
    run(limit.signal)
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  });

/** `running`: just pressed. `failed`: no clear answer. `retrying`: tried again by itself after a reload. */
type SignOut = 'no' | 'running' | 'failed' | 'retrying';

function SignOutScreen({ state, retry }: { state: SignOut; retry: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state === 'failed') box.current?.querySelector('button')?.focus();
  }, [state]);
  return (
    <main className="grid min-h-full place-items-center bg-ground px-4 py-10">
      <div
        ref={box}
        className="grid w-full max-w-[380px] justify-items-center gap-4 rounded-[var(--r-lg)] bg-surface p-7 shadow-[var(--sh)]"
      >
        {state === 'running' ? (
          <p role="status" className="m-0 text-center">
            Signing out...
          </p>
        ) : (
          <>
            <p role="alert" className="m-0 text-center">
              You may still be signed in. Try again.
            </p>
            <Button variant="primary" disabled={state === 'retrying'} onClick={retry}>
              Try again
            </Button>
          </>
        )}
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
  const [signOut, setSignOut] = useState<SignOut>(() =>
    reminder.get() === null ? 'no' : 'retrying',
  );
  const login = useCallback(
    async (body: LoginRequest) => {
      const res = await api.login(body);
      setSignedOut(false);
      // the next person must not meet the message of the last one
      setSignOut('no');
      reminder.set(null);
      dropData(qc);
      qc.setQueryData(ME_KEY, res);
      return res;
    },
    [qc],
  );
  // who pressed Sign out: a retry ends the session of this person only
  const leaving = useRef(reminder.get());
  const once = useOneAtATime();
  const endSession = useCallback(
    (shown: 'running' | 'retrying', retry: boolean) =>
      once(async () => {
        if (!retry) leaving.current = qc.getQueryData<MeResponse | null>(ME_KEY)?.user.id ?? '';
        setSignedOut(true);
        setSignOut(shown);
        reminder.set(leaving.current);
        try {
          const other = await withinLimit(async (signal) => {
            if (retry) {
              // the cookie is shared by the tabs: somebody else may have signed in meanwhile
              const now = await api.me(signal);
              if (now.user.id !== leaving.current) return now;
            }
            await api.logout(signal);
            return null;
          });
          if (other) {
            setSignedOut(false);
            setSignOut('no');
            reminder.set(null);
            await qc.cancelQueries({ queryKey: ME_KEY });
            dropData(qc);
            qc.setQueryData(ME_KEY, other);
            return;
          }
        } catch (e) {
          // 401: there is no session to end any more
          if (!(e instanceof ApiError && e.status === 401)) return setSignOut('failed');
        }
        // a read of /auth/me still on its way must not bring the session back
        await qc.cancelQueries({ queryKey: ME_KEY });
        qc.setQueryData(ME_KEY, null);
        dropData(qc);
      }),
    [qc, once],
  );
  const logout = useCallback(() => endSession('running', false), [endSession]);
  // after a reload: the message is on screen already, and the sign-out is tried once more
  useEffect(() => {
    if (reminder.get() !== null) void endSession('retrying', true);
  }, [endSession]);
  // no session, however that was learnt: nothing is left to warn about
  useEffect(() => {
    if (q.data !== null || signOut === 'no') return;
    reminder.set(null);
    setSignOut('no');
  }, [q.data, signOut]);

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
      {signOut !== 'no' && q.data !== null ? (
        <SignOutScreen state={signOut} retry={() => void endSession('running', true)} />
      ) : (
        children
      )}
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
