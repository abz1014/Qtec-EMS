import { useMemo } from 'react';
import { windowOnProductionDay } from '@qtech-ems/contracts';
import { useDevices, usePeriodCut } from '@/shared/api/queries';
import { useEnergy } from '@/shared/api/energyQueries';
import type { Device } from '@/shared/api/types';
import { describeSource } from '@/shared/hierarchy/resolveSources';
import type { GadgetContext, GadgetResult } from './types';

/** Enabled devices a gadget reads: the explicit device sources, or all enabled devices when none are set. */
export function useSourceDevices(ctx: GadgetContext) {
  const q = useDevices();
  const devices = useMemo<Device[]>(
    () =>
      (q.data ?? []).filter(
        (d) => d.enabled && (ctx.deviceIds === null || ctx.deviceIds.includes(d.id)),
      ),
    [q.data, ctx.deviceIds],
  );
  return { query: q, devices };
}

/** Folds several query states into one gadget lifecycle state. */
export function lifecycle(
  queries: Array<{ isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown }>,
): Extract<GadgetResult<never>, { state: 'loading' | 'error' }> | null {
  const failed = queries.find((q) => q.isError);
  if (failed)
    return {
      state: 'error',
      message: failed.error instanceof Error ? failed.error.message : 'Request failed',
      retry: () => queries.forEach((q) => void q.refetch()),
    };
  if (queries.some((q) => q.isPending)) return { state: 'loading' };
  return null;
}

/** When the figures of these queries were read: the oldest of them; null before any has data. */
export function readAt(...queries: Array<{ dataUpdatedAt: number }>): number | null {
  const at = queries.map((q) => q.dataUpdatedAt).filter((t) => t > 0);
  return at.length > 0 ? Math.min(...at) : null;
}

/** The live overview only refines a gadget (merges the current value): while it loads the gadget waits, if it fails the gadget still renders. */
export function liveOptional<T extends { isPending: boolean; refetch: () => unknown }>(q: T) {
  return { isPending: q.isPending, isError: false, error: null, refetch: q.refetch };
}

export const NO_SOURCES = 'No devices match this gadget’s sources.';

/** Energy for the gadget's devices over [from, to) at a grain. `enabled` follows the device list. */
export function useGadgetEnergy(
  ids: string[],
  tagKey: string,
  range: { from: string; to: string } | null,
  grain: 'hour' | 'day' | 'month',
  /** `long`: the whole period is "This month" or longer, although the request may stop short of it. */
  opts: { long?: boolean } = {},
) {
  const cut = usePeriodCut();
  // The range comes from a period preset. A day-grain range cut on the production day (F-1b) has production days
  // as its buckets, also when the day start was 00:00 for a part of it; any other range keeps midnight days.
  // The hour grain and the guard for a half-hour day start use the same rule, so every grain is passed the cut.
  const production =
    range !== null && windowOnProductionDay(cut, Date.parse(range.from), Date.parse(range.to));
  return useEnergy(
    {
      deviceIds: range ? ids : [],
      tagKey,
      from: range?.from ?? '',
      to: range?.to ?? '',
      grain,
      cut: production ? cut : null,
    },
    opts,
  );
}

/** What one row, bar or line of a gadget stands for: a source (node or device) and the devices behind it. */
export interface SourceUnit {
  id: string;
  name: string;
  deviceIds: string[];
  /** "total meter", "sum of 3 meters"; null for a single device. */
  note: string | null;
}

/**
 * The gadget's sources as units. With explicit sources there is one unit per source (a node reads as its
 * total meter, or the sum of what is metered below it); with none, one unit per enabled device.
 */
export function sourceUnits(ctx: GadgetContext, devices: Device[]): SourceUnit[] {
  const names = new Map(devices.map((d) => [d.id, d.name]));
  const enabled = new Set(devices.map((d) => d.id));
  if (!ctx.groups)
    return devices.map((d) => ({ id: d.id, name: d.name, deviceIds: [d.id], note: null }));
  return ctx.groups.map((g) => {
    const ids = g.deviceIds.filter((id) => enabled.has(id));
    const single = g.mode === 'device';
    return {
      id: g.selectionId,
      name: single ? (names.get(g.deviceIds[0] ?? '') ?? g.label) : g.label,
      deviceIds: ids,
      note: single
        ? g.retiredDeviceIds.length > 0
          ? 'retired meter'
          : null
        : describeSource({ ...g, meterCount: ids.length }),
    };
  });
}
