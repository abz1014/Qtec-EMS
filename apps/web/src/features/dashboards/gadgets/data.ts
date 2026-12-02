import { useMemo } from 'react';
import { useDevices, useEnergy } from '@/shared/api/queries';
import type { Device } from '@/shared/api/types';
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

export const NO_SOURCES = 'No devices match this gadget’s sources.';

/** Energy for the gadget's devices over [from, to) at a grain. `enabled` follows the device list. */
export function useGadgetEnergy(
  ids: string[],
  tagKey: string,
  range: { from: string; to: string } | null,
  grain: 'hour' | 'day',
) {
  return useEnergy({
    deviceIds: range ? ids : [],
    tagKey,
    from: range?.from ?? '',
    to: range?.to ?? '',
    grain,
  });
}
