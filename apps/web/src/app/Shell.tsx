import {
  Gauge,
  LayoutDashboard,
  BarChart3,
  BellRing,
  Moon,
  Sun,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { NavLink, Outlet } from 'react-router-dom';
import { Clock, LiveIndicator } from '@/shared/ui';
import { useTheme } from './theme';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
}

/** Add a screen here and in routes.tsx. */
export const NAV: NavItem[] = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/meters', label: 'Meters', icon: Gauge },
  { to: '/energy', label: 'Energy', icon: BarChart3 },
  { to: '/events', label: 'Events', icon: BellRing },
];

const link = ({ isActive }: { isActive: boolean }) =>
  `group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors ${
    isActive ? 'bg-power/12 text-power' : 'text-dim hover:bg-raised/60 hover:text-ink'
  }`;

export function Shell() {
  const { theme, toggle } = useTheme();
  return (
    <div className="flex h-full flex-col md:flex-row">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-3 focus:py-2"
      >
        Skip to content
      </a>

      <aside className="glass hidden shrink-0 flex-col gap-1 rounded-none border-y-0 border-l-0 p-3 md:flex md:w-[72px] xl:w-60">
        <div className="mb-5 flex items-center gap-3 px-2 pt-2">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-power text-bg shadow-[0_0_24px_-4px_rgb(var(--power)/0.7)]">
            <Zap size={20} strokeWidth={2.5} aria-hidden="true" />
          </span>
          <span className="hidden font-display text-lg font-semibold leading-none xl:block">
            Q-Tech EMS
          </span>
        </div>
        <nav aria-label="Main" className="flex flex-col gap-1">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} className={link} title={label}>
              <Icon size={20} aria-hidden="true" className="shrink-0" />
              <span className="hidden xl:inline">{label}</span>
              <span className="sr-only xl:hidden">{label}</span>
            </NavLink>
          ))}
        </nav>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-4 px-4 py-3 md:px-8">
          <div className="flex items-center gap-2 md:hidden">
            <Zap size={18} className="text-power" aria-hidden="true" />
            <span className="font-display font-semibold">Q-Tech EMS</span>
          </div>
          <p className="hidden font-display text-sm text-dim md:block">
            Q-Tech EMS · Site monitoring
          </p>
          <div className="flex items-center gap-3 md:gap-5">
            <LiveIndicator />
            <button
              type="button"
              onClick={toggle}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              className="grid h-9 w-9 place-items-center rounded-full border border-line/40 bg-surface/50 text-dim transition-colors hover:text-ink"
            >
              {theme === 'dark' ? (
                <Sun size={16} aria-hidden="true" />
              ) : (
                <Moon size={16} aria-hidden="true" />
              )}
            </button>
            <Clock />
          </div>
        </header>
        <main
          id="main"
          tabIndex={-1}
          className="min-h-0 flex-1 overflow-y-auto px-4 pb-24 pt-2 md:px-8 md:pb-10"
        >
          <div className="mx-auto max-w-[1840px]">
            <Outlet />
          </div>
        </main>
      </div>

      <nav
        aria-label="Main"
        className="glass fixed inset-x-0 bottom-0 z-40 flex justify-around rounded-none border-x-0 border-b-0 p-1.5 md:hidden"
      >
        {NAV.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              `flex flex-1 flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] ${isActive ? 'text-power' : 'text-dim'}`
            }
          >
            <Icon size={20} aria-hidden="true" />
            {label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
