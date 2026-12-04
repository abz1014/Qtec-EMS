import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { RouteSkeleton } from '@/design';
import logo from '@/assets/logo-qtech-mark.png';
import { useActiveAlarms, useDataHealth } from '@/shared/api/queries';
import { useActiveSite } from '@/shared/site';
import { prefetchRoute } from '@/shared/lazy';
import { useAuth, ROLE_LABEL } from '../auth';
import { useTheme } from '../theme';
import { isV2Tab, rememberTabPath, rememberedTabPath, tabOfPath } from '../uiFlags';
import { barClock } from './clock';
import { Ico } from './icons';
import { readCollapsed, writeCollapsed } from './library/collapsed';

// Loaded on demand to keep the entry chunk inside its size budget.
const LibraryV2 = lazy(() => import('./LibraryV2').then((m) => ({ default: m.LibraryV2 })));
import { LIBRARY_SPECS, parseV2Route, V2_TABS } from './librarySpec';
import { PopMenu } from './PopMenu';
import './shell.css';

const PRIORITIES = [
  ['high', 'H', 'High'],
  ['medium', 'M', 'Medium'],
  ['low', 'L', 'Low'],
] as const;

function Clock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <span className="tb-clock" title="Pakistan Time">
      {barClock(now)}
    </span>
  );
}

function initials(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean);
  return (w.length > 1 ? `${w[0]![0]}${w[w.length - 1]![0]}` : name.slice(0, 2)).toUpperCase();
}

function UserButton() {
  const { me, authEnabled, can, logout } = useAuth();
  const nav = useNavigate();
  if (!me) return null;
  const items = [
    { label: `${me.user.displayName} (${ROLE_LABEL[me.user.role]})`, disabled: true },
    { sep: true, label: '' },
    { label: 'My account', onClick: () => nav('/account') },
    ...(can('users.manage') ? [{ label: 'Users', onClick: () => nav('/setup/users') }] : []),
    ...(authEnabled
      ? [
          {
            label: 'Sign out',
            onClick: () => {
              void logout()
                .catch(() => undefined)
                .then(() => nav('/login', { replace: true }));
            },
          },
        ]
      : []),
  ];
  return (
    <PopMenu
      label={`User menu, ${me.user.displayName}`}
      triggerClass="tb-user"
      trigger={initials(me.user.displayName)}
      items={items}
    />
  );
}

/** The redesign frame: green top bar with tabs, the sliding library panel, and the content area. */
export function ShellV2() {
  const { pathname, search } = useLocation();
  const { theme } = useTheme();
  const { sites, site, siteId, setSiteId } = useActiveSite();
  const counts = useActiveAlarms(siteId).data?.counts ?? null;
  const pct = useDataHealth().data?.pct;
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const route = parseV2Route(pathname);
  const showLib = route !== null && LIBRARY_SPECS[route.tab] !== undefined;
  const tab = tabOfPath(pathname);
  const here = useRef(pathname + search);
  here.current = pathname + search;

  // The redesign is light only: ignore a dark choice made in the legacy shell while we are here.
  useEffect(() => {
    const root = document.documentElement;
    const prev = root.dataset.theme;
    root.dataset.theme = 'light';
    return () => {
      root.dataset.theme = prev ?? theme;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (tab) rememberTabPath(tab, here.current);
  }, [tab, pathname, search]);

  const tabHref = (t: (typeof V2_TABS)[number]) => {
    const remembered = rememberedTabPath(t.tab, search);
    if (remembered) return remembered;
    return isV2Tab(t.tab, search) ? t.to : t.legacy;
  };

  const setLib = (c: boolean) => {
    setCollapsed(c);
    writeCollapsed(c);
  };
  const healthText = pct === null || pct === undefined ? '—' : `${Math.round(pct)}%`;

  return (
    <div
      className={`ems-v2${showLib ? '' : ' no-lib'}${collapsed ? ' lib-collapsed' : ''}`}
      data-testid="shell-v2"
    >
      <div id="app">
        <a
          href="#content"
          onClick={(e) => {
            e.preventDefault();
            document.getElementById('content')?.focus();
          }}
          className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-3 focus:py-2"
        >
          Skip to content
        </a>
        <header id="topbar" className="q-noprint">
          <Link
            to="/dashboards/plant-energy/summary"
            className="brand"
            aria-label="Q-Tech EMS home"
          >
            <img src={logo} alt="" width={30} height={30} />
            <span className="brand-name">Q-Tech EMS</span>
          </Link>
          <nav className="tabs" aria-label="Main">
            {V2_TABS.map((t) => (
              <NavLink
                key={t.tab}
                to={tabHref(t)}
                className={() => `tab${tab === t.tab ? ' active' : ''}`}
                aria-current={tab === t.tab ? 'page' : undefined}
                onMouseEnter={() => prefetchRoute(t.legacy)}
                onFocus={() => prefetchRoute(t.legacy)}
              >
                {t.label}
              </NavLink>
            ))}
          </nav>
          <div className="tb-right">
            {sites.length > 1 ? (
              <select
                className="tb-site"
                aria-label="Site"
                value={site?.id}
                onChange={(e) => setSiteId(e.target.value)}
                style={{ background: 'transparent', color: 'inherit', border: 0, font: 'inherit' }}
              >
                {sites.map((s) => (
                  <option key={s.id} value={s.id} style={{ color: '#1a2230' }}>
                    {s.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="tb-site">{site?.name ?? ''}</span>
            )}
            <Link
              to="/alarms/active"
              className="tb-alarms"
              title="Active alarms (High / Medium / Low)"
              aria-label={`Active alarms: ${counts?.high ?? 0} high, ${counts?.medium ?? 0} medium, ${counts?.low ?? 0} low`}
            >
              {PRIORITIES.map(([key, letter, name]) => (
                <span
                  key={key}
                  className={`chip p-${letter}`}
                  title={`${name} priority active alarms`}
                  data-priority={key}
                >
                  {counts?.[key] ?? 0}
                </span>
              ))}
            </Link>
            <Link
              to="/diagrams/comms"
              className="tb-health"
              title="Data health: share of active meters reporting"
              aria-label={`Data health ${healthText.replace('%', '')} percent`}
            >
              <Ico name="heart" size={16} />
              <span>{healthText}</span>
            </Link>
            <Clock />
            <Link
              to="/setup"
              className={`tb-btn${tab === 'setup' ? ' active' : ''}`}
              title="Setup"
              aria-label="Setup"
            >
              <Ico name="gear" />
            </Link>
            <UserButton />
          </div>
        </header>
        <div id="body" data-bg={route ? 'sky' : 'plain'}>
          <aside id="library" aria-label="Library">
            {showLib && route && (
              <Suspense fallback={null}>
                <LibraryV2 route={route} onCollapsed={setLib} />
              </Suspense>
            )}
          </aside>
          <main id="content" tabIndex={-1}>
            <div className={route ? 'view' : 'ems-legacy'}>
              <Suspense fallback={<RouteSkeleton />}>
                <Outlet />
              </Suspense>
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}
