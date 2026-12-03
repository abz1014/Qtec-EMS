import { ChevronDown, LogOut, UserRound, Users } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from './AuthProvider';
import { ROLE_LABEL } from './gating';

/**
 * Header identity: role chip plus a user menu (My account, Users for admins, Sign out). With AUTH=off the
 * server acts as "dev (engineer)": the "Local access" pill stays and there is nothing to sign out of.
 */
export function UserMenu() {
  const { me, authEnabled, can, logout } = useAuth();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  if (!me) return null;
  const who = `${me.user.displayName} (${me.user.role})`;
  if (!authEnabled) {
    return (
      <span className="inline-flex items-center gap-2" title={`Local access: ${who}`}>
        <span className="rounded-full bg-brand-bg px-3 py-1 text-xs font-semibold text-ink">
          Local access
        </span>
        <span
          role="img"
          aria-label={`${me.user.username} (${me.user.role})`}
          className="grid h-8 w-8 place-items-center rounded-full bg-head text-muted"
        >
          <UserRound size={16} aria-hidden="true" />
        </span>
      </span>
    );
  }

  const onKey = (e: React.KeyboardEvent) => {
    const items = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    if (e.key === 'Escape') {
      setOpen(false);
      trigger.current?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const i = items.indexOf(document.activeElement as HTMLElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <span ref={root} className="relative inline-flex items-center gap-2" onKeyDown={onKey}>
      <span className="rounded-full bg-brand-bg px-3 py-1 text-xs font-semibold text-ink">
        {ROLE_LABEL[me.user.role]}
      </span>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={`User menu, ${me.user.displayName}`}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex h-8 items-center gap-1 rounded-full bg-head pl-2.5 pr-2 text-xs font-semibold text-ink"
      >
        <UserRound size={15} aria-hidden="true" />
        <span className="max-w-[8rem] truncate">{me.user.displayName}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && (
        <div
          id={id}
          role="menu"
          aria-label="User menu"
          className="absolute right-0 top-full z-40 mt-2 grid min-w-[13rem] gap-0.5 rounded-[var(--r-md)] bg-surface p-1.5 text-sm shadow-[var(--sh)]"
        >
          <p className="px-3 py-1.5 text-xs text-muted">Signed in as {me.user.username}</p>
          <Link role="menuitem" to="/account" onClick={() => setOpen(false)} className="q-mi">
            <UserRound size={15} aria-hidden="true" /> My account
          </Link>
          {can('users.manage') && (
            <Link role="menuitem" to="/setup/users" onClick={() => setOpen(false)} className="q-mi">
              <Users size={15} aria-hidden="true" /> Users
            </Link>
          )}
          <button
            role="menuitem"
            type="button"
            className="q-mi"
            onClick={async () => {
              setOpen(false);
              await logout().catch(() => undefined);
              nav('/login', { replace: true });
            }}
          >
            <LogOut size={15} aria-hidden="true" /> Sign out
          </button>
        </div>
      )}
    </span>
  );
}
