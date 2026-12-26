import { PageHead } from '@/features/setup/v2/PageHead';
import {
  PASSWORD_MIN_LENGTH_FLOOR,
  ROLES,
  USERNAME_PATTERN,
  type Role,
  type UpdateUserRequest,
  type UserDto,
} from '@qtech-ems/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ROLE_LABEL, useAuth } from '@/app/auth';
import {
  Button,
  Dialog,
  EmptyState,
  Field,
  HScroll,
  Panel,
  Pill,
  Select,
  Skeleton,
  TextInput,
} from '@/design';
import { api } from '@/shared/api/client';
import { writeErrorText } from '@/features/account/errors';
import { fmtWhen } from '@/features/account/AccountPage';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';

const KEY = ['auth', 'users'] as const;

function RoleSelect({
  value,
  onChange,
  ...rest
}: { value: Role; onChange: (r: Role) => void; disabled?: boolean } & Omit<
  React.SelectHTMLAttributes<HTMLSelectElement>,
  'value' | 'onChange'
>) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value as Role)} {...rest}>
      {ROLES.map((r) => (
        <option key={r} value={r}>
          {ROLE_LABEL[r]}
        </option>
      ))}
    </Select>
  );
}

function FormError({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" className="text-sm text-bad-text">
      {text}
    </p>
  ) : null;
}

function CreateDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const once = useOneAtATime();
  const m = useMutation({
    mutationFn: () => api.createUser({ username, displayName, role, password }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: KEY });
      setUsername('');
      setDisplayName('');
      setPassword('');
      setRole('viewer');
      onClose();
    },
    onError: (e) => setErr(writeErrorText(e)),
  });
  const userOk = USERNAME_PATTERN.test(username);
  const valid = userOk && displayName.trim() && password.length >= PASSWORD_MIN_LENGTH_FLOOR;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (valid) void once(() => m.mutateAsync().catch(() => undefined));
  };
  return (
    <Dialog open={open} title="Add user" onClose={onClose}>
      <form onSubmit={submit} className="grid gap-3">
        <Field
          label="Username"
          hint="3-64 letters, digits, . _ -"
          error={username && !userOk ? 'Not a valid username' : undefined}
        >
          <TextInput
            autoComplete="off"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </Field>
        <Field label="Display name">
          <TextInput value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </Field>
        <Field label="Role">
          <RoleSelect value={role} onChange={setRole} />
        </Field>
        <Field
          label="Initial password"
          hint={`At least the length your administrator set (never under ${PASSWORD_MIN_LENGTH_FLOOR} characters)`}
        >
          <TextInput
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <FormError text={err} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!valid || m.isPending}>
            Add user
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function EditDialog({
  user,
  self,
  onClose,
}: {
  user: UserDto;
  self: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  // the user as the window was opened: only what differs from it is sent
  const [opened] = useState(user);
  const [displayName, setDisplayName] = useState(user.displayName);
  const [role, setRole] = useState<Role>(user.role);
  const [active, setActive] = useState(!user.disabled);
  const [err, setErr] = useState<string | null>(null);
  const name = displayName.trim();
  // Only what was changed here. Role and account state go with the value they were changed from, so the server can
  // refuse when someone else changed it meanwhile.
  const changes: UpdateUserRequest = {
    ...(name !== opened.displayName ? { displayName: name } : {}),
    ...(!self && role !== opened.role ? { role, roleWas: opened.role } : {}),
    ...(!self && active === opened.disabled
      ? { disabled: !active, disabledWas: opened.disabled }
      : {}),
  };
  const unchanged = Object.keys(changes).length === 0;
  const m = useMutation({
    mutationFn: (unlock?: true) =>
      api.updateUser(user.id, { ...changes, ...(unlock ? { unlock } : {}) }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: KEY });
      onClose();
    },
    onError: (e) => {
      setErr(writeErrorText(e));
      // the list behind the window shows what is stored now
      void qc.invalidateQueries({ queryKey: KEY });
    },
  });
  const selfNote = 'You cannot change your own role or access';
  return (
    <Dialog open title={`Edit ${user.username}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setErr(null);
          if (name && !unchanged) m.mutate(undefined);
        }}
        className="grid gap-3"
      >
        <Field label="Display name">
          <TextInput value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </Field>
        <Field label="Role" hint={self ? selfNote : 'Changing the role signs the user out'}>
          <RoleSelect value={role} onChange={setRole} disabled={self} />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={active}
            disabled={self}
            onChange={(e) => setActive(e.target.checked)}
          />
          Account is active
        </label>
        {user.lockedUntil && (
          <div className="flex items-center gap-2 text-sm">
            <Pill tone="warn">Locked until {fmtWhen(user.lockedUntil)}</Pill>
            <Button size="sm" onClick={() => m.mutate(true)}>
              Unlock
            </Button>
          </div>
        )}
        <FormError text={err} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={m.isPending}
            stableTree
            disabledReason={unchanged ? 'No changes to save' : ''}
          >
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function PasswordDialog({ user, onClose }: { user: UserDto; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.setUserPassword(user.id, { password }),
    onSuccess: onClose,
    onError: (e) => setErr(writeErrorText(e)),
  });
  const valid = password.length >= PASSWORD_MIN_LENGTH_FLOOR;
  return (
    <Dialog open title={`Set password for ${user.username}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setErr(null);
          if (valid) m.mutate();
        }}
        className="grid gap-3"
      >
        <Field
          label="New password"
          hint={`At least the length your administrator set (never under ${PASSWORD_MIN_LENGTH_FLOOR} characters). All of the user's sessions are signed out.`}
        >
          <TextInput
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <FormError text={err} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!valid || m.isPending}>
            Set password
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

type Modal = { kind: 'create' } | { kind: 'edit' | 'password'; user: UserDto } | null;

export function UsersPage({ v2 = false }: { v2?: boolean } = {}) {
  const { me } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.users() });
  const [modal, setModal] = useState<Modal>(null);
  const [note, setNote] = useState<string | null>(null);
  const revoke = useMutation({
    mutationFn: (u: UserDto) => api.revokeUserSessions(u.id).then((r) => ({ u, ...r })),
    onSuccess: ({ u, revoked }) => {
      setNote(`Signed ${u.username} out of ${revoked} session${revoked === 1 ? '' : 's'}.`);
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => setNote(writeErrorText(e)),
  });
  const close = () => setModal(null);

  return (
    <div
      className={
        v2 ? 'grid grid-cols-[minmax(0,1fr)] gap-4' : 'grid grid-cols-[minmax(0,1fr)] gap-4 pt-4'
      }
    >
      <PageHead
        v2={v2}
        title="Users"
        legacyRow="flex items-center justify-between gap-3"
        extra={
          <Button size="sm" variant="primary" onClick={() => setModal({ kind: 'create' })}>
            Add user
          </Button>
        }
      />
      {note && (
        <p role="status" className="text-sm text-muted">
          {note}
        </p>
      )}
      <Panel>
        {q.isLoading && <Skeleton height={160} />}
        {q.isError && <p role="alert">Could not load users.</p>}
        {q.data && q.data.length === 0 && <EmptyState title="No users yet" />}
        {q.data && q.data.length > 0 && (
          <HScroll role="region" aria-label="Users table" tabIndex={0}>
            <table className="q-table q-stack">
              <caption className="sr-only">User accounts</caption>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Username</th>
                  <th scope="col">Role</th>
                  <th scope="col">Status</th>
                  <th scope="col">Password changed</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {q.data.map((u) => (
                  <tr key={u.id}>
                    <td className="font-semibold" data-label="Name">
                      {u.displayName}
                    </td>
                    <td data-label="Username">{u.username}</td>
                    <td data-label="Role">{ROLE_LABEL[u.role]}</td>
                    <td data-label="Status">
                      {u.disabled ? (
                        <Pill tone="nd">Disabled</Pill>
                      ) : u.lockedUntil ? (
                        <Pill tone="warn">Locked</Pill>
                      ) : (
                        <Pill tone="ok">Active</Pill>
                      )}
                    </td>
                    <td data-label="Password changed">{fmtWhen(u.passwordChangedAt)}</td>
                    <td>
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <Button
                          size="sm"
                          aria-label={`Edit ${u.username}`}
                          onClick={() => setModal({ kind: 'edit', user: u })}
                        >
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          aria-label={`Set password for ${u.username}`}
                          onClick={() => setModal({ kind: 'password', user: u })}
                        >
                          Set password
                        </Button>
                        <Button
                          size="sm"
                          aria-label={`Revoke sessions of ${u.username}`}
                          disabled={revoke.isPending}
                          onClick={() => revoke.mutate(u)}
                        >
                          Revoke sessions
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </HScroll>
        )}
      </Panel>
      <CreateDialog open={modal?.kind === 'create'} onClose={close} />
      {modal?.kind === 'edit' && (
        <EditDialog user={modal.user} self={modal.user.id === me?.user.id} onClose={close} />
      )}
      {modal?.kind === 'password' && <PasswordDialog user={modal.user} onClose={close} />}
    </div>
  );
}
