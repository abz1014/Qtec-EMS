import { useMemo } from 'react';
import { resolvedDeviceIds, resolveSources, useHierarchy } from '@/shared/hierarchy';
import { periodSubtitle } from '@/design/charts';
import { SITE_TIMEZONE, resolvePeriod, type GadgetDoc } from '@qtech-ems/contracts';
import { csvFileName, downloadCsv, toCsv } from './csv';
import { GadgetFrame } from './GadgetFrame';
import { getGadgetDefinition, resolveDeviceIds, resolveOptions } from './registry';
import type { AnyGadgetDefinition, GadgetContext, GadgetSize } from './types';

export interface GadgetProps {
  gadget: GadgetDoc;
  /** Epoch ms used to resolve the period; the renderer passes one value for the whole dashboard. */
  now: number;
}

function Unavailable({ gadget }: { gadget: GadgetDoc }) {
  return (
    <GadgetFrame
      title={gadget.title}
      periodLabel="—"
      subtitle={SITE_TIMEZONE}
      status={{ state: 'error', message: `Gadget type "${gadget.type}" is not available.` }}
    >
      {() => null}
    </GadgetFrame>
  );
}

/**
 * Devices a gadget reads: device sources directly, node sources through the hierarchy (A12
 * resolveSources). null = all enabled devices (no sources). While the hierarchy loads, a gadget that
 * has node sources reads nothing.
 */
function useSourceDeviceIds(sources: GadgetDoc['sources']): string[] | null {
  const nodeIds = useMemo(
    () => sources.flatMap((s) => (s.kind === 'node' ? [s.id] : [])),
    [sources],
  );
  const { data } = useHierarchy(undefined, { enabled: nodeIds.length > 0 });
  return useMemo(() => {
    const direct = resolveDeviceIds(sources);
    if (direct === null || nodeIds.length === 0) return direct;
    if (!data) return direct;
    return [...new Set([...direct, ...resolvedDeviceIds(resolveSources(nodeIds, data))])];
  }, [sources, nodeIds, data]);
}

function GadgetBody({ def, gadget, now }: GadgetProps & { def: AnyGadgetDefinition }) {
  const period = useMemo(
    () => resolvePeriod(gadget.period, now, gadget.compare),
    [gadget.period, gadget.compare, now],
  );
  const options = useMemo(() => resolveOptions(def, gadget.options), [def, gadget.options]);
  const deviceIds = useSourceDeviceIds(gadget.sources);
  const base: Omit<GadgetContext, 'size'> = {
    gadget,
    period,
    options,
    measurement: gadget.measurement ?? def.defaultMeasurement,
    deviceIds,
  };
  const ctx: GadgetContext = { ...base, size: 'normal' };
  // The type is fixed per gadget instance (the host is keyed by type), so hook order is stable.
  const result = def.useData(ctx);

  const subtitle = def.live
    ? `Live · ${SITE_TIMEZONE}`
    : periodSubtitle({
        label: period.current.label,
        from: new Date(period.current.from),
        to: new Date(Math.min(period.now, period.current.to)),
        timeZone: SITE_TIMEZONE,
      });
  const Bodyview = def.View;
  const ready = result.state === 'ready';

  return (
    <GadgetFrame
      title={gadget.title}
      unit={def.unit(ctx, ready ? result.data : undefined)}
      periodLabel={def.live ? 'Live' : period.label}
      subtitle={subtitle}
      status={result.state === 'ready' ? { state: 'ready' } : result}
      onExportCsv={
        ready
          ? () => downloadCsv(csvFileName(gadget.title), toCsv(def.toCsv(result.data, ctx)))
          : undefined
      }
    >
      {(size: GadgetSize) =>
        ready ? <Bodyview data={result.data} ctx={{ ...base, size }} /> : null
      }
    </GadgetFrame>
  );
}

/** Resolves a DashboardDoc gadget entry against the registry and renders it in its frame. */
export function Gadget({ gadget, now }: GadgetProps) {
  const def = getGadgetDefinition(gadget.type);
  if (!def) return <Unavailable gadget={gadget} />;
  return <GadgetBody key={gadget.type} def={def} gadget={gadget} now={now} />;
}
