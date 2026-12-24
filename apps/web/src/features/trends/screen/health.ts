import { useMemo } from 'react';
import { useDevices } from '@/shared/api/queries';
import { useMeterHealth, useMeterRows } from '@/shared/live/useMeterState';
import type { MeterHealth, MeterState } from '@/shared/live/meterState';
import { fmtDateShort, fmtTime } from '../v2/model';
import type { Health, HealthOf } from './ForList';

const when = (iso: string, now: number): string => {
  const t = Date.parse(iso);
  return fmtDateShort(t) === fmtDateShort(now) ? fmtTime(t) : `${fmtDateShort(t)} ${fmtTime(t)}`;
};

/**
 * The dot of one meter (owner 2026-12-24): green good and fresh, amber stale, red offline or communication
 * failure, grey disabled or retired.
 */
export function healthDot(
  flags: { retired: boolean; disabled: boolean },
  state: MeterState | undefined,
  health: MeterHealth | undefined,
  lastSeen: string | null,
  now: number,
): Health | undefined {
  if (flags.retired) return { tone: 'gr', text: 'retired', note: 'retired' };
  if (flags.disabled) return { tone: 'gr', text: 'switched off', note: 'switched off' };
  if (!state && !health) return undefined;
  if (state?.kind === 'never' || (!lastSeen && health?.kind === 'offline'))
    return { tone: 'off', text: 'never connected', note: 'never connected' };
  if (state?.kind === 'comm_fail' || health?.kind === 'offline') {
    const text = lastSeen ? `offline since ${when(lastSeen, now)}` : 'offline';
    return { tone: 'off', text, note: text };
  }
  if (health?.kind === 'stale') {
    const text = lastSeen ? `last reading ${when(lastSeen, now)}` : 'late';
    return { tone: 'stale', text, note: text };
  }
  return { tone: 'ok', text: 'Fresh', note: '' };
}

export function useHealthDots(retired: ReadonlySet<string>): HealthOf {
  const rows = useMeterRows();
  const health = useMeterHealth();
  const devices = useDevices();
  return useMemo(() => {
    const now = Date.now();
    const byId = new Map((rows ?? []).map((r) => [r.id, r]));
    const enabled = new Map((devices.data ?? []).map((d) => [d.id, d.enabled]));
    return (id: string) => {
      const row = byId.get(id);
      return healthDot(
        { retired: retired.has(id), disabled: enabled.get(id) === false },
        row?.state,
        health?.get(id),
        row?.lastSeen ?? null,
        now,
      );
    };
  }, [rows, health, devices.data, retired]);
}
