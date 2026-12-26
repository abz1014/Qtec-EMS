import { PageHead } from '@/features/setup/v2/PageHead';
import { PASSWORD_MIN_LENGTH_FLOOR } from '@qtech-ems/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ROLE_LABEL, useAuth } from '@/app/auth';
import { Button, EmptyState, Field, HScroll, Panel, Pill, Skeleton, TextInput } from '@/design';
import { ApiError, api } from '@/shared/api/client';
import { SITE_TZ } from '@/shared/lib/time';
import { errorText, writeErrorText } from './errors';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';

const fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: SITE_TZ,
  dateStyle: 'medium',
  timeStyle: 'short',
});
export const fmtWhen = (iso: string) => fmt.format(new Date(iso));

const SESSIONS_KEY = ['auth', 'sessions'] as const;

function ChangePassword() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const qc = useQueryClient();
  const once = useOneAtATime();
  const m = useMutation({
    mutationFn: () => api.changePassword({ currentPassword: current, newPassword: next }),
    onSuccess: () => {
      setCurrent('');
      setNext('');
      setAgain('');
      setNote({ ok: true, text: 'Password changed. Your other sessions were signed out.' });
      void qc.invalidateQueries({ queryKey: SESSIONS_KEY });
    },
    onError: (e) => setNote({ ok: false, text: writeErrorText(e) }),
  });
  const mismatch = again.length > 0 && again !== next;
  const tooShort = next.length > 0 && next.length < PASSWORD_MIN_LENGTH_FLOOR;
  const valid = current && next.length >= PASSWORD_MIN_LENGTH_FLOOR && next === again;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setNote(null);
    if (valid) void once(() => m.mutateAsync().catch(() => undefined));
  };
  return (
    <Panel title="Change password">
      <form onSubmit={submit} className="grid max-w-sm gap-3">
        <Field label="Current password">
          <TextInput
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </Field>
        <Field
          label="New password"
          hint={`At least the length your administrator set (never under ${PASSWORD_MIN_LENGTH_FLOOR} characters)`}
          error={tooShort ? `Use at least ${PASSWORD_MIN_LENGTH_FLOOR} characters` : undefined}
        >
          <TextInput
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        </Field>
        <Field label="Repeat new password" error={mismatch ? 'Passwords do not match' : undefined}>
          <TextInput
            type="password"
            autoComplete="new-password"
            value={again}
            onChange={(e) => setAgain(e.target.value)}
          />
        </Field>
        {note && (
          <p
            role={note.ok ? 'status' : 'alert'}
            className={`text-sm ${note.ok ? 'text-ok-text' : 'text-bad-text'}`}
          >
            {note.text}
          </p>
        )}
        <div>
          <Button type="submit" variant="primary" disabled={!valid || m.isPending}>
            {m.isPending ? 'Saving…' : 'Change password'}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

function Sessions() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: SESSIONS_KEY, queryFn: () => api.sessions() });
  const [problem, setProblem] = useState<string | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeSession(id),
    onMutate: () => setProblem(null),
    onError: (e) =>
      setProblem(
        e instanceof ApiError && e.status < 500
          ? errorText(e)
          : 'That session may still be signed in. Try again.',
      ),
    // not awaited: offline the list waits for the network, and the button must not wait with it
    onSettled: () => void qc.invalidateQueries({ queryKey: SESSIONS_KEY }),
  });
  return (
    <Panel title="My sessions">
      {q.isLoading && <Skeleton height={96} />}
      {q.isError && <p role="alert">Could not load your sessions.</p>}
      {problem && (
        <p role="alert" className="text-sm text-bad-text">
          {problem}
        </p>
      )}
      {q.data && (
        <HScroll role="region" aria-label="Sessions table" tabIndex={0}>
          <table className="q-table q-stack">
            <caption className="sr-only">Places you are signed in</caption>
            <thead>
              <tr>
                <th scope="col">Device</th>
                <th scope="col">Address</th>
                <th scope="col">Signed in</th>
                <th scope="col">Last active</th>
                <th scope="col">Expires</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {q.data.map((s) => (
                <tr key={s.id}>
                  <td className="sm:max-w-[18rem]" data-label="Device">
                    <span className="flex items-center justify-end gap-2 sm:justify-start">
                      <span className="min-w-0 sm:truncate" title={s.userAgent ?? undefined}>
                        {s.userAgent ?? 'Unknown'}
                      </span>
                      {s.current && (
                        <span className="shrink-0 whitespace-nowrap">
                          <Pill tone="ok">This session</Pill>
                        </span>
                      )}
                    </span>
                  </td>
                  <td data-label="Address">{s.ip ?? '-'}</td>
                  <td data-label="Signed in">{fmtWhen(s.createdAt)}</td>
                  <td data-label="Last active">{fmtWhen(s.lastSeenAt)}</td>
                  <td data-label="Expires">{fmtWhen(s.expiresAt)}</td>
                  <td>
                    <Button
                      size="sm"
                      disabled={revoke.isPending}
                      disabledReason={
                        s.current
                          ? 'This is the session you are using. Sign out instead.'
                          : undefined
                      }
                      onClick={() => revoke.mutate(s.id)}
                      aria-label={`Sign out session from ${s.ip ?? 'unknown address'}`}
                    >
                      Sign out
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </HScroll>
      )}
    </Panel>
  );
}

export function AccountPage({ v2 = false }: { v2?: boolean } = {}) {
  const { me, authEnabled } = useAuth();
  return (
    <div
      className={
        v2
          ? 'grid grid-cols-[minmax(0,1fr)] gap-5'
          : 'grid max-w-4xl grid-cols-[minmax(0,1fr)] gap-5 pt-4'
      }
    >
      <PageHead v2={v2} title="My account" />
      {me && (
        <p className="text-sm text-muted">
          {me.user.displayName} ({me.user.username}) · {ROLE_LABEL[me.user.role]}
        </p>
      )}
      {authEnabled ? (
        <>
          <Sessions />
          <ChangePassword />
        </>
      ) : (
        <EmptyState
          as="h2"
          title="Local access"
          description="Sign-in is turned off on this installation, so there are no accounts or sessions to manage."
        />
      )}
    </div>
  );
}
