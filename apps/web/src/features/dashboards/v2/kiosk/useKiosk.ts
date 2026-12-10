import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '@/shared/api/client';
import { runAsUser } from '@/shared/api/background';
import { useAuth } from '@/app/auth';
import {
  KIOSK_CURSOR_HIDE_MS,
  KIOSK_HEARTBEAT_MS,
  parseKiosk,
  rotateList,
  withoutKiosk,
  type KioskParams,
} from './kioskParams';

/** Kiosk state for the current URL. Only dashboard pages can be shown in kiosk mode. */
export function useKioskParams(isDashboard: boolean): KioskParams {
  const { search } = useLocation();
  const p = parseKiosk(search);
  return isDashboard ? p : { ...p, active: false };
}

/** Leave kiosk: same page, kiosk parameters removed. */
export function useExitKiosk(): () => void {
  const { pathname, search, hash } = useLocation();
  const nav = useNavigate();
  return () => nav({ pathname, search: withoutKiosk(search), hash }, { replace: true });
}

/** Esc exits (unless something else, such as an open dialog, handled it). */
export function useKioskEscape(active: boolean, exit: () => void) {
  const ref = useRef(exit);
  ref.current = exit;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      ref.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);
}

/** True once the pointer and keyboard have been still for 5 s. */
export function useIdleCursor(active: boolean): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (!active) {
      setIdle(false);
      return;
    }
    let t: ReturnType<typeof setTimeout>;
    const arm = () => {
      clearTimeout(t);
      setIdle(false);
      t = setTimeout(() => setIdle(true), KIOSK_CURSOR_HIDE_MS);
    };
    arm();
    const evs = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'wheel'] as const;
    evs.forEach((e) => window.addEventListener(e, arm, { passive: true }));
    return () => {
      clearTimeout(t);
      evs.forEach((e) => window.removeEventListener(e, arm));
    };
  }, [active]);
  return idle;
}

/** `rotate=a,b,c&every=60`: step to the next dashboard every `every` seconds, keeping the kiosk parameters. */
export function useKioskRotate(active: boolean, params: KioskParams) {
  const { pathname, search } = useLocation();
  const nav = useNavigate();
  const [, , folder = '', item = ''] = pathname.split('/');
  // Bare ids mean the folder where kiosk started, kept in a ref so it does not follow the rotation.
  const start = useRef<string | null>(null);
  if (!active) start.current = null;
  else start.current ??= folder;
  const list = rotateList(params.rotate, start.current ?? folder);
  const here = `/dashboards/${folder}/${item}`;
  const key = list.join('|');
  useEffect(() => {
    if (!active || list.length < 2) return;
    const id = setInterval(() => {
      const i = list.indexOf(here);
      nav({ pathname: list[(i + 1) % list.length]!, search }, { replace: true });
    }, params.every * 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, key, here, search, params.every, nav]);
}

/**
 * A wall display has no user activity. Automatic refreshes and the live stream do not extend the session
 * (the API only slides the idle timer on calls a person makes), so in kiosk mode every signed-in role asks
 * /auth/me at once and then every 2 minutes. This call is deliberately NOT marked as background: it is the keep-alive.
 */
export function useKioskHeartbeat(active: boolean) {
  const { role } = useAuth();
  const on = active && role !== null;
  useEffect(() => {
    if (!on) return;
    const beat = () => runAsUser(() => void api.me().catch(() => undefined));
    beat();
    const id = setInterval(beat, KIOSK_HEARTBEAT_MS);
    return () => clearInterval(id);
  }, [on]);
}
