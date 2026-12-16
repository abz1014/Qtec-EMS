import { useMemo } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { CostResponse, EnergyUsageReportDoc, NodeEnergy } from '@qtech-ems/contracts';
import { toSiteIso } from '@/features/energy/model';
import {
  buildEnergyUsageReport,
  REPORT_TAG,
  type ReportPreset,
} from '@/features/reports/energy-usage/model';
import { api, request } from '@/shared/api/client';
import { useNodeEnergy, useSiteSettings } from '@/shared/api/queries';
import type { EnergyGrain } from '@/shared/api/types';
import {
  RETIRED_PREFIX,
  UNASSIGNED_PREFIX,
  pruneNested,
  resolveSources,
  selectionOverlaps,
  useHierarchy,
} from '@/shared/hierarchy';
import { useActiveSite } from '@/shared/site';
import { presetText } from './periods';
import type { CostTile } from './view';

/** What one Generate click fixes: the report never changes after it, whatever the pickers do next. */
export interface RunParams {
  id: number;
  now: number;
  /** Selected node ids; empty = the site total meter. */
  selection: string[];
  preset: string;
  from: number;
  /** Exclusive. */
  to: number;
  rollup: EnergyGrain;
  generatedBy: string;
}

/** Fixture-mode extension of the cost answer (amounts that ride along while no tariff is set). */
type CostAnswer = CostResponse & { sample?: Pick<CostResponse, 'totals'> };

type CostQuery = { nodeIds: string[]; from: number; to: number };

/** The cost tile of a period for the given nodes: real cost once a tariff is set, the example amount only where the API sends one. */
export function useReportCost(
  q: { nodeIds: string[]; from: number; to: number } | 'na' | null,
): CostTile {
  const res = useQuery({
    queryKey: ['report-cost', q] as const,
    queryFn: ({ signal }) =>
      request<CostAnswer>(
        '/cost',
        {
          nodeIds: (q as CostQuery).nodeIds.join(','),
          from: toSiteIso((q as CostQuery).from),
          to: toSiteIso((q as CostQuery).to),
          grain: 'total',
        },
        { signal },
      ),
    enabled: q !== null && q !== 'na',
    staleTime: 30_000,
    retry: false,
  });
  const data = res.data;
  const isError = res.isError;
  const na = q === 'na';
  const pending = !na && (q === null || res.isPending);
  return useMemo((): CostTile => {
    if (na) return { state: 'na' };
    if (pending) return { state: 'loading' };
    if (isError || !data) return { state: 'error' };
    if (data.configured && data.totals.total !== null)
      return { state: 'value', total: data.totals.total, note: '' };
    const sample = data.sample?.totals.total;
    if (!data.configured && sample != null)
      return { state: 'value', total: sample, note: 'example tariff' };
    return { state: 'unset' };
  }, [na, pending, data, isError]);
}

/**
 * The /cost query of a selection: empty selection = the site total (no node ids), otherwise the selected
 * nodes. A selection of only unassigned meters has no cost at all (never the site cost).
 */
export function costQuery(
  requested: readonly string[],
  selection: readonly string[],
  from: number,
  to: number,
): CostQuery | 'na' {
  if (requested.length === 0) return { nodeIds: [], from, to };
  // Only a selection made of unassigned meters alone has no cost; anything else is costed by its nodes.
  if (requested.every((s) => s.startsWith(UNASSIGNED_PREFIX))) return 'na';
  const nodeIds = selection
    .filter((s) => !s.startsWith(UNASSIGNED_PREFIX))
    .map((s) => (s.startsWith(RETIRED_PREFIX) ? s.slice(RETIRED_PREFIX.length) : s));
  return { nodeIds, from, to };
}

/** The hour-grain windows (at most 60 days each) of a run for the given meters; none for an hour report. */
function hourlyWindows(run: RunParams | null, ids: string[]) {
  if (!run || run.rollup !== 'day' || ids.length === 0) return [];
  const out: { ids: string[]; from: string; to: string }[] = [];
  for (let a = run.from; a < run.to; a += 60 * 86_400_000)
    out.push({ ids, from: toSiteIso(a), to: toSiteIso(Math.min(run.to, a + 60 * 86_400_000)) });
  return out;
}

export type EnergyReportState =
  | { state: 'loading' }
  | { state: 'error'; retry: () => void }
  | {
      state: 'ready';
      doc: EnergyUsageReportDoc;
      factor: number | null;
      cost: CostTile;
      /** The ticked meters overlapped and were counted once. */
      overlap: boolean;
    };

/**
 * Generates the Energy Usage report of a run: node energy from `GET /energy/nodes` (the one source of every
 * energy figure), the sources resolved by the shared resolver (empty = the site total meter, an ancestor wins,
 * retired meters are never counted) and the cost tile.
 */
export function useEnergyReport(run: RunParams | null): EnergyReportState {
  const { siteId, site } = useActiveSite();
  const hier = useHierarchy(siteId);
  const settings = useSiteSettings(siteId);
  const q = useNodeEnergy(
    run
      ? {
          siteId,
          tagKey: REPORT_TAG,
          from: toSiteIso(run.from),
          to: toSiteIso(run.to),
          grain: run.rollup,
        }
      : null,
  );
  const selection = useMemo(() => {
    if (!run || !hier.index) return null;
    if (run.selection.length > 0) return pruneNested(run.selection, hier.index);
    return hier.index.root ? [hier.index.root.id] : [];
  }, [run, hier.index]);

  // Day reports read the selected meters' hour-grain energy too, in windows the service allows (60 days),
  // because the data hours are counted per hour (energyAverage.ts). An hour report already has them; hour and month reports keep their former average.
  const hourlyIds = useMemo(() => {
    if (!run || run.rollup !== 'day' || !hier.index || !selection || !q.data) return [];
    const have = new Set(
      q.data.devices.filter((d) => d.tagKey === REPORT_TAG).map((d) => d.deviceId),
    );
    const ids = resolveSources(selection, hier.index, {
      unassigned: hier.data?.unassigned,
    }).flatMap((s) => s.deviceIds);
    return [...new Set(ids)].filter((id) => have.has(id)).sort();
  }, [run, hier.index, hier.data, selection, q.data]);
  const hourly = useQueries({
    queries: hourlyWindows(run, hourlyIds).map((w) => ({
      queryKey: ['node-energy', 'report-hourly', w] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.nodeEnergy(
          { deviceId: w.ids, tagKey: REPORT_TAG, from: w.from, to: w.to, grain: 'hour' },
          signal,
        ),
    })),
  });
  const hourlyPending = hourly.some((h) => h.isPending);
  const hourlyDevices = useMemo(() => {
    if (hourlyIds.length === 0 || hourly.length === 0 || hourly.some((h) => !h.data))
      return undefined;
    const merged = new Map<string, NodeEnergy['devices'][number]>();
    for (const h of hourly)
      for (const d of h.data!.devices) {
        const m = merged.get(d.deviceId);
        merged.set(d.deviceId, m ? { ...m, series: [...m.series, ...d.series] } : d);
      }
    return [...merged.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hourlyIds, ...hourly.map((h) => h.data)]);

  const ready =
    !!run &&
    !!q.data &&
    !q.isPlaceholderData &&
    !q.isFetching &&
    !!hier.data &&
    !settings.isPending &&
    !hourlyPending;

  const cost = useReportCost(
    ready && run && selection ? costQuery(run.selection, selection, run.from, run.to) : null,
  );

  const doc = useMemo(() => {
    if (!ready || !run || !q.data || !hier.index || !selection) return null;
    const sources = resolveSources(selection, hier.index, { unassigned: hier.data?.unassigned });
    const built = buildEnergyUsageReport({
      data: q.data,
      ...(hourlyDevices ? { hourly: hourlyDevices } : {}),
      sources,
      siteId: siteId ?? null,
      siteName: site?.name ?? siteId ?? 'Site',
      generatedBy: run.generatedBy,
      now: run.now,
      preset: run.preset as ReportPreset,
      range: { from: run.from, to: run.to },
      rollup: run.rollup,
      includeQuality: true,
      emissionFactorKgPerKwh: settings.data?.emissionFactorKgPerKwh ?? null,
    });
    built.period.label = presetText(run.preset);
    if (run.selection.length === 0 && built.sources[0]) {
      const s = sources[0]!;
      const meter = s.mode === 'total' ? hier.index.deviceNames.get(s.deviceIds[0]!) : undefined;
      built.sources[0] = {
        ...built.sources[0],
        label: `Site total (${meter ?? `sum of ${s.meterCount} meters`})`,
      };
    }
    return built;
  }, [
    ready,
    run,
    q.data,
    hourlyDevices,
    hier.index,
    hier.data,
    selection,
    siteId,
    site,
    settings.data,
  ]);

  const factor = settings.data?.emissionFactorKgPerKwh ?? null;
  // Checked on what was ticked, before the ancestor-wins pruning, so a selection that overlaps says so.
  const overlap = useMemo(
    () => !!run && !!hier.index && selectionOverlaps(run.selection, hier.index),
    [run, hier.index],
  );
  const failed = !!run && q.isError && !doc;
  const refetch = q.refetch;
  // One stable object per result, so the report view and its charts are not rebuilt on every render.
  return useMemo((): EnergyReportState => {
    if (failed) return { state: 'error', retry: () => void refetch() };
    if (!run || !doc) return { state: 'loading' };
    return { state: 'ready', doc, factor, cost, overlap };
  }, [run, doc, factor, cost, overlap, failed, refetch]);
}

/**
 * The cost a run stores with it: its total at the rates of the day it was made. Omitted (so a reopened run
 * recomputes) while loading, for unassigned meters, when the cost call failed, and for an "example tariff" figure.
 */
export function costSnapshot(tile: CostTile, now: number): EnergyUsageReportDoc['cost'] {
  if (tile.state === 'value' && tile.note === 'example tariff') return undefined;
  if (tile.state === 'value')
    return { totalPkr: tile.total, partial: false, computedAt: toSiteIso(now) };
  if (tile.state === 'unset') return { totalPkr: null, partial: false, computedAt: toSiteIso(now) };
  return undefined;
}

/** The tile of a stored cost snapshot: the figure saved with the run, whatever the tariff says today. */
export function snapshotTile(cost: NonNullable<EnergyUsageReportDoc['cost']>): CostTile {
  return cost.totalPkr === null
    ? { state: 'unset' }
    : {
        state: 'value',
        total: cost.totalPkr,
        note: cost.partial ? 'as saved, partial' : 'as saved',
      };
}

/**
 * Cost of a stored run. A run saved with its cost snapshot shows that figure and asks nothing; an older
 * document has no snapshot and is recomputed at the current tariff rates. A run saved with an empty selection
 * (one "Site total" source) asks for the site total exactly like live generation does.
 */
export function useStoredRunCost(doc: EnergyUsageReportDoc | null): CostTile {
  const { siteId } = useActiveSite();
  const rootId = useHierarchy(siteId).index?.root?.id ?? null;
  const snapshot = doc?.cost ?? null;
  const query = useMemo(() => {
    if (!doc || snapshot || rootId === null) return null;
    const ids = doc.sources.map((s) => s.id);
    // An empty selection is stored as its one resolved source, the site root, and is costed as the site total.
    const siteTotal = ids.length === 1 && ids[0] === rootId;
    return costQuery(
      siteTotal ? [] : ids,
      ids,
      Date.parse(doc.period.from),
      Date.parse(doc.period.to),
    );
  }, [doc, snapshot, rootId]);
  const tile = useReportCost(query);
  return useMemo(
    (): CostTile =>
      snapshot
        ? snapshotTile(snapshot)
        : tile.state === 'value'
          ? { ...tile, note: tile.note ? `${tile.note}, current rates` : 'at current tariff rates' }
          : tile,
    [snapshot, tile],
  );
}
