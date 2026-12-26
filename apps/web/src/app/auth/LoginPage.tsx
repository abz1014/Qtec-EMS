import { PASSWORD_MAX_LENGTH } from '@qtech-ems/contracts';
import { Zap } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Field, TextInput } from '@/design';
import { ApiError } from '@/shared/api/client';
import { useAuth } from './AuthProvider';
import { safeReturnTo } from './returnTo';

/** One message for unknown user and wrong password (the API answers identically). */
export const INVALID_MESSAGE = 'Invalid username or password.';
export const LOCKED_MESSAGE = 'Too many attempts. Try again in about 15 minutes.';

export function loginErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 429 || /too many/i.test(e.message)) return LOCKED_MESSAGE;
    if (e.status === 401 || e.status === 400) return INVALID_MESSAGE;
    // the server says why it could not (a busy database); a proxy's error page says nothing
    if (e.status === 503 && e.body?.message) return e.body.message;
  }
  return 'Could not reach the server. Check your connection and try again.';
}

export function LoginPage() {
  const { status, login } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const returnTo = safeReturnTo(params.get('returnTo'));
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (status === 'authenticated' && !busy) return <Navigate to={returnTo} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await login({ username: username.trim(), password });
      nav(returnTo, { replace: true });
    } catch (err) {
      setError(loginErrorMessage(err));
      setPassword('');
      setBusy(false);
    }
  };

  return (
    <main className="grid min-h-full place-items-center bg-ground px-4 py-10">
      <div className="w-full max-w-[380px]">
        <div className="mb-6 flex items-center justify-center gap-2.5 text-lg font-semibold tracking-tight">
          <span className="grid h-8 w-8 place-items-center rounded-[10px] bg-brand text-brand-ink shadow-soft">
            <Zap size={18} strokeWidth={2.5} aria-hidden="true" />
          </span>
          Q-Tech EMS
        </div>
        <form
          onSubmit={submit}
          noValidate
          aria-labelledby="login-title"
          className="grid gap-4 rounded-[var(--r-lg)] bg-surface p-7 shadow-[var(--sh)]"
        >
          <div>
            <h1 id="login-title" className="text-xl font-semibold tracking-tight">
              Sign in
            </h1>
            <p className="mt-1 text-sm text-muted">Use your Q-Tech EMS account.</p>
          </div>
          {error && (
            <p
              role="alert"
              className="rounded-[var(--r-sm)] bg-bad-bg px-3 py-2 text-sm text-bad-text"
            >
              {error}
            </p>
          )}
          <Field label="Username">
            <TextInput
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </Field>
          <Field label="Password">
            <TextInput
              name="password"
              type="password"
              autoComplete="current-password"
              required
              maxLength={PASSWORD_MAX_LENGTH}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !username.trim() || !password}
            aria-busy={busy}
          >
            {busy ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>
      </div>
    </main>
  );
}
