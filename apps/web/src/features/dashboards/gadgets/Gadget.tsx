import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useIsFetching } from '@tanstack/react-query';
import {
  SITE_TIMEZONE,
  resolvePeriod,
  type GadgetDoc,
  type PeriodPreset,
} from '@qtech-ems/contracts';
import { fmtRange } from './model';
import { csvFileName, downloadCsv, toCsv } from './csv';
import { GadgetDetail } from '../detail/lazy';
import { GadgetFrame } from './GadgetFrame';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { usePeriodCut } from '@/shared/api/queries';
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
  /** Called when the card's period dropdown changes. */
  onPeriod?: (preset: PeriodPreset) => void;
}

/**
 * Lets a host (the Dashboards page) own the detail view: it opens a route-backed overlay, so the detail
 * is linkable and Back closes it. Without a host a gadget opens its own detail dialog.
 */
export const GadgetDetailHost = createContext<{ open: (gadgetId: string) => void } | null>(null);

/**
 * Lets a host (the Dashboards workspace) own each card's period: it saves the choice into the dashboard
 * (My and Shared) or keeps it for the session (System). Without a host a card keeps the choice itself.
 */
export const GadgetPeriodHost = createContext<{
  setPeriod: (gadgetId: string, preset: PeriodPreset) => void;
} | null>(null);

/**
 * When the card's data last refreshed: the first time it is ready, then whenever a fetch settles or the
 * dashboard's own refresh tick moves. Queries are shared, so this is the dashboard's refresh, not one card's.
 */
function useUpdatedAt(ready: boolean, now: number): number | null {
  const fetching = useIsFetching();
  const prev = useRef(fetching);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const settled = prev.current > 0 && fetching === 0;
    prev.current = fetching;
    if (ready && (at === null || settled)) setAt(Date.now());
  }, [ready, fetching, at]);
  useEffect(() => {
    if (ready) setAt(Date.now());
  }, [now, ready]);
  return ready ? at : null;
}

function Unavailable({ gadget }: { gadget: GadgetDoc }) {
  return (
    <GadgetFrame
      title={gadget.title}
      periodLabel="—"
      subtitle={SITE_TIMEZONE}
      status={{
        state: 'empty',
        title: 'Shown in the new interface',
        reason: `The "${gadget.type}" gadget is part of the new interface and is not shown here.`,
      }}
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
  onPeriod,
}: GadgetProps & {
  def: AnyGadgetDefinition;
  resolved: ResolvedGadgetSources;
  siteId: string | null;
}) {
  const cut = usePeriodCut();
  const period = useMemo(
    () =>
      resolvePeriod(
        def.fixedPeriod ?? gadget.period,
        now,
        def.fixedPeriod ? 'none' : gadget.compare,
        cut,
      ),
    [def.fixedPeriod, gadget.period, gadget.compare, now, cut],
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
    : fmtRange(period.current.from, Math.min(period.now, period.current.to));
  const Bodyview = def.View;
  const ready = result.state === 'ready';
  const updatedAt = useUpdatedAt(ready, now);

  return (
    <GadgetFrame
      title={gadget.title}
      unit={def.unit(ctx, ready ? result.data : undefined)}
      periodLabel={def.live ? 'Live' : (def.fixedPeriodLabel ?? period.label)}
      subtitle={subtitle}
      period={
        def.live || def.fixedPeriod || !onPeriod
          ? undefined
          : { value: gadget.period, onChange: onPeriod }
      }
      updatedAt={updatedAt}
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
function NodeGadget({
  def,
  gadget,
  now,
  onMaximize,
  onPeriod,
}: GadgetProps & { def: AnyGadgetDefinition }) {
  const h = useHierarchy();
  const resolved = useMemo(
    () => resolveGadgetSources(gadget.sources, h.data, { allMeters: def.allMeters }),
    [gadget.sources, h.data, def.allMeters],
  );
  // with no sources the hierarchy only names the site total: if it cannot load, read every enabled meter
  const optional = gadget.sources.length === 0;
  if (h.isPending || (h.isError && !optional))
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
      onPeriod={onPeriod}
    />
  );
}

function PlainGadget({
  def,
  gadget,
  now,
  onMaximize,
  onPeriod,
}: GadgetProps & { def: AnyGadgetDefinition }) {
  const resolved = useMemo(
    () => resolveGadgetSources(gadget.sources, null, { allMeters: def.allMeters }),
    [gadget.sources, def.allMeters],
  );
  return (
    <GadgetBody
      key={gadget.type}
      def={def}
      gadget={gadget}
      now={now}
      resolved={resolved}
      siteId={null}
      onMaximize={onMaximize}
      onPeriod={onPeriod}
    />
  );
}

/** Resolves a DashboardDoc gadget entry against the registry and renders it in its frame. */
export function Gadget({ gadget, now }: GadgetProps) {
  const host = useContext(GadgetDetailHost);
  const periodHost = useContext(GadgetPeriodHost);
  const [local, setLocal] = useState(false);
  const [localPeriod, setLocalPeriod] = useState<PeriodPreset | null>(null);
  const def = getGadgetDefinition(gadget.type);
  if (!def) return <Unavailable gadget={gadget} />;
  const onMaximize = () => (host ? host.open(gadget.id) : setLocal(true));
  // with a host the doc already carries the choice; alone, the card remembers it
  const shown = !periodHost && localPeriod ? { ...gadget, period: localPeriod } : gadget;
  const onPeriod = (p: PeriodPreset) =>
    periodHost ? periodHost.setPeriod(gadget.id, p) : setLocalPeriod(p);
  return (
    <>
      {hasNodeSources(shown.sources) && !(def.allMeters && shown.sources.length === 0) ? (
        <NodeGadget
          def={def}
          gadget={shown}
          now={now}
          onMaximize={onMaximize}
          onPeriod={onPeriod}
        />
      ) : (
        <PlainGadget
          def={def}
          gadget={shown}
          now={now}
          onMaximize={onMaximize}
          onPeriod={onPeriod}
        />
      )}
      {local && <GadgetDetail gadget={shown} onClose={() => setLocal(false)} />}
    </>
  );
}
