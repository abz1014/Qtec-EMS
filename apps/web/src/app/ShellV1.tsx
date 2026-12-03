import { Menu, Moon, Sun, X, Zap } from 'lucide-react';
import { Suspense, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { RouteSkeleton } from '@/design';
import { prefetchRoute } from '@/shared/lazy';
import { Clock, LiveIndicator } from '@/shared/ui';
import {
  AlarmCounters,
  DataHealthLive,
  MobileStatusChip,
  OfflineCounter,
  SitePicker,
} from './HeaderParts';
import { UserMenu } from './auth';
import { NAV } from './nav';
import { useTheme } from './theme';

const tab = ({ isActive }: { isActive: boolean }) =>
  `flex items-center rounded-full px-5 py-1.5 text-[12.5px] transition-colors ${
    isActive
      ? 'bg-surface font-semibold text-ink shadow-soft before:mr-2 before:h-1.5 before:w-1.5 before:rounded-full before:bg-brand'
      : 'font-medium text-muted hover:text-ink'
  }`;

const mobileTab = ({ isActive }: { isActive: boolean }) =>
  `flex items-center rounded-xl px-3 py-2.5 text-sm ${
    isActive ? 'bg-brand-bg font-semibold text-ink' : 'text-muted hover:text-ink'
  }`;

export function ShellV1() {
  const { theme, toggle } = useTheme();
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  // Close the mobile menu after navigating.
  useEffect(() => setOpen(false), [pathname]);

  return (
    <div className="q-shell flex h-full flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-3 focus:py-2"
      >
        Skip to content
      </a>

      <header className="q-noprint relative z-30 flex shrink-0 items-center gap-x-3 gap-y-2 md:flex-wrap bg-surface/70 px-4 py-2 backdrop-blur md:px-5">
        <div className="mr-1 flex shrink-0 items-center gap-2.5 whitespace-nowrap font-semibold tracking-tight">
          <span className="grid h-[26px] w-[26px] place-items-center rounded-[9px] bg-brand text-brand-ink shadow-soft">
            <Zap size={15} strokeWidth={2.5} aria-hidden="true" />
          </span>
          Q-Tech EMS
        </div>
        {/* Phones get one compact bar; the full status lives in the menu sheet. */}
        <span className="ml-auto flex min-w-0 md:hidden">
          <MobileStatusChip
            onClick={() => setOpen((o) => !o)}
            expanded={open}
            controls="mobile-nav"
          />
        </span>
        <span className="hidden items-center gap-x-3 md:contents">
          <SitePicker />
          <OfflineCounter />
          <AlarmCounters />
          <DataHealthLive />
        </span>
        <div className="flex items-center gap-2 md:ml-auto md:gap-3">
          <span className="hidden items-center gap-3 md:flex">
            <LiveIndicator />
            <Clock />
          </span>
          <button
            type="button"
            onClick={toggle}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            className="grid h-8 w-8 place-items-center rounded-full bg-head text-muted transition-colors hover:text-ink"
          >
            {theme === 'dark' ? (
              <Sun size={15} aria-hidden="true" />
            ) : (
              <Moon size={15} aria-hidden="true" />
            )}
          </button>
          <span className="hidden md:inline-flex">
            <UserMenu />
          </span>
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-controls="mobile-nav"
            aria-label={open ? 'Close menu' : 'Open menu'}
            className="grid h-8 w-8 place-items-center rounded-full bg-head text-ink md:hidden"
          >
            {open ? <X size={16} aria-hidden="true" /> : <Menu size={16} aria-hidden="true" />}
          </button>
        </div>
      </header>

      <div className="q-noprint hidden shrink-0 items-center px-5 pb-3 pt-1 md:flex">
        <nav aria-label="Main" className="inline-flex gap-0.5 rounded-full bg-head p-1">
          {NAV.map(({ to, label }) => (
            <NavLink
              key={to}
              to={to}
              className={tab}
              onMouseEnter={() => prefetchRoute(to)}
              onFocus={() => prefetchRoute(to)}
            >
              {label}
            </NavLink>
          ))}
        </nav>
        <aside aria-label="Time zone" className="ml-auto">
          <p className="text-[11px] text-muted">All times Asia/Karachi (PKT, UTC+5)</p>
        </aside>
      </div>

      {open && (
        <div
          id="mobile-nav"
          className="q-noprint shrink-0 space-y-3 bg-surface px-4 pb-3 md:hidden"
        >
          <nav aria-label="Main" className="flex flex-col gap-0.5">
            {NAV.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                className={mobileTab}
                onClick={() => setOpen(false)}
                onFocus={() => prefetchRoute(to)}
              >
                <Icon size={18} aria-hidden="true" className="mr-3 shrink-0" />
                {label}
              </NavLink>
            ))}
          </nav>
          <section aria-label="Status" className="space-y-2 border-t border-head pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <SitePicker />
              <OfflineCounter />
              <AlarmCounters />
              <DataHealthLive />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <LiveIndicator />
              <Clock />
            </div>
            <UserMenu />
          </section>
        </div>
      )}

      <main
        id="main"
        tabIndex={-1}
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-10 pt-2 md:px-8"
      >
        <p className="q-noprint mb-2 text-[11px] text-muted md:hidden">
          All times Asia/Karachi (PKT, UTC+5)
        </p>
        <div className="mx-auto max-w-[1840px]">
          <Suspense fallback={<RouteSkeleton />}>
            <Outlet />
          </Suspense>
        </div>
      </main>
    </div>
  );
}
