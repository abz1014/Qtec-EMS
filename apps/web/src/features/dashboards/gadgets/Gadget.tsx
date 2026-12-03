import { createContext, useContext, useMemo, useState } from 'react';
import { periodSubtitle } from '@/design/charts';
import { SITE_TIMEZONE, resolvePeriod, type GadgetDoc } from '@qtech-ems/contracts';
import { csvFileName, downloadCsv, toCsv } from './csv';
import { GadgetDetail } from '../detail/GadgetDetail';
import { GadgetFrame } from './GadgetFrame';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import {
  getGadgetDefinition,
  hasNodeSources,
  resolveGadgetSources,
  resolveOptions,
  type ResolvedGadgetSources,
} from './registry';
import type { AnyGadgetDefinition, GadgetContext, GadgetSize } from './types';

export interface GadgetProps {
  gadget: GadgetDoc;
  /** Epoch ms used to resolve the period; the renderer passes one value for the whole dashboard. */
  now: number;
  /** Opens the gadget's detail view. */
  onMaximize?: () => void;
}

/**
 * Lets a host (the Dashboards page) own the detail view: it opens a route-backed overlay, so the detail
 * is linkable and Back closes it. Without a host a gadget opens its own detail dialog.
 */
export const GadgetDetailHost = createContext<{ open: (gadgetId: string) => void } | null>(null);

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

function GadgetBody({
  def,
  gadget,
  now,
  resolved,
  siteId,
  onMaximize,
}: GadgetProps & {
  def: AnyGadgetDefinition;
  resolved: ResolvedGadgetSources;
  siteId: string | null;
}) {
  const period = useMemo(
    () => resolvePeriod(gadget.period, now, gadget.compare),
    [gadget.period, gadget.compare, now],
  );
  const options = useMemo(() => resolveOptions(def, gadget.options), [def, gadget.options]);
  const base: Omit<GadgetContext, 'size'> = {
    gadget,
    period,
    options,
    measurement: gadget.measurement ?? def.defaultMeasurement,
    deviceIds: resolved.deviceIds,
    groups: resolved.groups,
    siteId,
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
      onMaximize={onMaximize}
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

/** A gadget with hierarchy node sources: waits for the hierarchy, then resolves them to devices. */
function NodeGadget({ def, gadget, now, onMaximize }: GadgetProps & { def: AnyGadgetDefinition }) {
  const h = useHierarchy();
  const resolved = useMemo(
    () => resolveGadgetSources(gadget.sources, h.data),
    [gadget.sources, h.data],
  );
  if (h.isPending || h.isError)
    return (
      <GadgetFrame
        title={gadget.title}
        periodLabel="—"
        subtitle={SITE_TIMEZONE}
        status={
          h.isError
            ? {
                state: 'error',
                message: 'Could not load the site hierarchy.',
                retry: () => void h.refetch(),
              }
            : { state: 'loading' }
        }
      >
        {() => null}
      </GadgetFrame>
    );
  return (
    <GadgetBody
      key={gadget.type}
      def={def}
      gadget={gadget}
      now={now}
      resolved={resolved}
      siteId={h.data?.siteId ?? null}
      onMaximize={onMaximize}
    />
  );
}

function PlainGadget({ def, gadget, now, onMaximize }: GadgetProps & { def: AnyGadgetDefinition }) {
  const resolved = useMemo(() => resolveGadgetSources(gadget.sources), [gadget.sources]);
  return (
    <GadgetBody
      key={gadget.type}
      def={def}
      gadget={gadget}
      now={now}
      resolved={resolved}
      siteId={null}
      onMaximize={onMaximize}
    />
  );
}

/** Resolves a DashboardDoc gadget entry against the registry and renders it in its frame. */
export function Gadget({ gadget, now }: GadgetProps) {
  const host = useContext(GadgetDetailHost);
  const [local, setLocal] = useState(false);
  const def = getGadgetDefinition(gadget.type);
  if (!def) return <Unavailable gadget={gadget} />;
  const onMaximize = () => (host ? host.open(gadget.id) : setLocal(true));
  return (
    <>
      {hasNodeSources(gadget.sources) ? (
        <NodeGadget def={def} gadget={gadget} now={now} onMaximize={onMaximize} />
      ) : (
        <PlainGadget def={def} gadget={gadget} now={now} onMaximize={onMaximize} />
      )}
      {local && <GadgetDetail gadget={gadget} onClose={() => setLocal(false)} />}
    </>
  );
}
