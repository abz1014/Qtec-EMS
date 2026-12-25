import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { RouteSkeleton, dataHealthStateWord, noDataText } from '@/design';
import logo from '@/assets/logo-qtech-mark.png';
import { useDataHealth } from '@/shared/api/queries';
import { AlarmAnnunciator } from '@/shared/alarms/AlarmAnnunciator';
import { soundStore, useAlarmSound } from '@/shared/alarms/AlarmSound';
import { useActiveSite } from '@/shared/site';
import { prefetchRoute } from '@/shared/lazy';
import { useAuth, ROLE_LABEL } from '../auth';
import { isV2Tab, rememberTabPath, rememberedTabPath, tabOfPath } from '../uiFlags';
import { barClock } from './clock';
import {
  KioskChrome,
  useExitKiosk,
  useIdleCursor,
  useKioskEscape,
  useKioskHeartbeat,
  useKioskParams,
  useKioskRotate,
} from '@/features/dashboards/v2/kiosk';
import { Ico } from './icons';
import { readCollapsed, writeCollapsed } from './library/collapsed';

// Loaded on demand to keep the entry chunk inside its size budget.
const LibraryV2 = lazy(() => import('./LibraryV2').then((m) => ({ default: m.LibraryV2 })));
import { bodyBackground, LIBRARY_SPECS, parseV2Route, V2_TABS } from './librarySpec';
import { PopMenu } from './PopMenu';
import './shell.css';
import { useOpenHeld } from '@/shared/energyReview/queries';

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
  const soundOn = useAlarmSound((s) => s.enabled);
  if (!me) return null;
  const items = [
    { label: `${me.user.displayName} (${ROLE_LABEL[me.user.role]})`, disabled: true },
    { sep: true, label: '' },
    { label: 'My account', onClick: () => nav('/account') },
    {
      label: soundOn ? 'Disable alarm sound' : 'Enable alarm sound',
      title: 'Beep when a new High alarm arrives',
      onClick: () => (soundOn ? soundStore.getState().disable() : soundStore.getState().enable()),
    },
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
      label={`${initials(me.user.displayName)}, user menu, ${me.user.displayName}`}
      triggerClass="tb-user"
      trigger={initials(me.user.displayName)}
      items={items}
    />
  );
}

/** The gear: Setup, with the number of held energy readings that wait for review (C-1). */
function SetupButton({ active }: { active: boolean }) {
  const waiting = useOpenHeld().data?.length ?? 0;
  // the name stays "Setup"; the number is its description
  const note = waiting
    ? `${waiting} held ${waiting === 1 ? 'reading' : 'readings'} waiting for review`
    : '';
  // the badge sits beside the link, not in it: text inside would have to be part of its name
  return (
    <span className="tb-counted">
      <Link
        to="/setup"
        className={`tb-btn${active ? ' active' : ''}`}
        title={note ? `Setup: ${note}` : 'Setup'}
        aria-label="Setup"
        aria-describedby={note ? 'tb-held' : undefined}
      >
        <Ico name="gear" />
      </Link>
      {note && (
        <>
          <span className="tb-count" aria-hidden="true">
            {waiting > 99 ? '99+' : waiting}
          </span>
          <span id="tb-held" className="sr-only">
            {note}
          </span>
        </>
      )}
    </span>
  );
}

/** The redesign frame: green top bar with tabs, the sliding library panel, and the content area. */
export function ShellV2() {
  const { pathname, search } = useLocation();
  const { sites, site, setSiteId } = useActiveSite();
  const health = useDataHealth().data;
  const pct = health?.pct;
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const route = parseV2Route(pathname);
  const showLib = route !== null && LIBRARY_SPECS[route.tab] !== undefined;
  const tab = tabOfPath(pathname);
  const kiosk = useKioskParams(route?.tab === 'dashboards' && !!route.folder && !!route.item);
  const exitKiosk = useExitKiosk();
  const cursorIdle = useIdleCursor(kiosk.active);
  useKioskEscape(kiosk.active, exitKiosk);
  useKioskRotate(kiosk.active, kiosk);
  useKioskHeartbeat(kiosk.active);
  const here = useRef(pathname + search);
  here.current = pathname + search;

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
  const healthText = health?.noData
    ? noDataText(health.noData)
    : pct === null || pct === undefined
      ? health?.collecting
        ? 'Collecting data'
        : '—'
      : `${Math.round(pct)}%`;
  // Spoken only when the state changes (collecting / no data / good / reduced / low), not on every percentage.
  const healthWord = dataHealthStateWord(pct === null || pct === undefined ? null : pct / 100, {
    collecting: health?.collecting === true,
    noData: health?.noData,
  });

  return (
    <div
      className={`ems-v2${showLib && !kiosk.active ? '' : ' no-lib'}${collapsed ? ' lib-collapsed' : ''}${kiosk.active ? ' kiosk' : ''}${kiosk.active && cursorIdle ? ' kiosk-idle' : ''}`}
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
        {kiosk.active && (
          <KioskChrome params={kiosk} onExit={exitKiosk}>
            <AlarmAnnunciator />
            <span className="tb-health" aria-label={`${healthText}, data health`}>
              <Ico name="heart" size={16} />
              <span>{healthText}</span>
            </span>
            <span role="status" className="sr-only">
              Data health: {healthWord}
            </span>
            <Clock />
          </KioskChrome>
        )}
        {!kiosk.active &&
          // prettier-ignore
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
            <AlarmAnnunciator />
            <Link
              to="/diagrams/comms"
              className="tb-health"
              title="Data health: share of active meters reporting"
              aria-label={`${healthText}, data health`}
            >
              <Ico name="heart" size={16} />
              <span>{healthText}</span>
            </Link>
            <span role="status" className="sr-only">
              Data health: {healthWord}
            </span>
            <Clock />
            <SetupButton active={tab === 'setup'} />
            <UserButton />
          </div>
        </header>}
        <div id="body" data-bg={bodyBackground(route)}>
          <aside id="library" aria-label="Library">
            {showLib && !kiosk.active && route && (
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
