import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CostResponse, EnergyUsageReportDoc } from '@qtech-ems/contracts';
import { toSiteIso } from '@/features/energy/model';
import {
  buildEnergyUsageReport,
  REPORT_TAG,
  type ReportPreset,
} from '@/features/reports/energy-usage/model';
import { request } from '@/shared/api/client';
import { useNodeEnergy, useSiteSettings } from '@/shared/api/queries';
import type { EnergyGrain } from '@/shared/api/types';
import { RETIRED_PREFIX, pruneNested, resolveSources, useHierarchy } from '@/shared/hierarchy';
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

/** The cost tile of a period for the given nodes: real cost once a tariff is set, the example amount only where the API sends one. */
export function useReportCost(q: { nodeIds: string[]; from: number; to: number } | null): CostTile {
  const res = useQuery({
    queryKey: ['report-cost', q] as const,
    queryFn: ({ signal }) =>
      request<CostAnswer>(
        '/cost',
        {
          nodeIds: q!.nodeIds.join(','),
          from: toSiteIso(q!.from),
          to: toSiteIso(q!.to),
          grain: 'total',
        },
        { signal },
      ),
    enabled: q !== null,
    staleTime: 30_000,
    retry: false,
  });
  const data = res.data;
  const pending = q === null || res.isPending;
  return useMemo((): CostTile => {
    if (pending) return { state: 'loading' };
    if (!data) return { state: 'unset' };
    if (data.configured && data.totals.total !== null)
      return { state: 'value', total: data.totals.total, note: '' };
    const sample = data.sample?.totals.total;
    if (!data.configured && sample != null)
      return { state: 'value', total: sample, note: 'example tariff' };
    return { state: 'unset' };
  }, [pending, data]);
}

export type EnergyReportState =
  | { state: 'loading' }
  | { state: 'error'; retry: () => void }
  | { state: 'ready'; doc: EnergyUsageReportDoc; factor: number | null; cost: CostTile };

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
  const ready =
    !!run &&
    !!q.data &&
    !q.isPlaceholderData &&
    !q.isFetching &&
    !!hier.data &&
    !settings.isPending;

  const selection = useMemo(() => {
    if (!run || !hier.index) return null;
    if (run.selection.length > 0) return pruneNested(run.selection, hier.index);
    return hier.index.root ? [hier.index.root.id] : [];
  }, [run, hier.index]);

  const cost = useReportCost(
    ready && run && selection
      ? {
          nodeIds:
            run.selection.length === 0
              ? []
              : selection!
                  .filter((s) => !s.startsWith('unassigned:'))
                  .map((s) => (s.startsWith(RETIRED_PREFIX) ? s.slice(RETIRED_PREFIX.length) : s)),
          from: run.from,
          to: run.to,
        }
      : null,
  );

  const doc = useMemo(() => {
    if (!ready || !run || !q.data || !hier.index || !selection) return null;
    const sources = resolveSources(selection, hier.index, { unassigned: hier.data?.unassigned });
    const built = buildEnergyUsageReport({
      data: q.data,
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
  }, [ready, run, q.data, hier.index, hier.data, selection, siteId, site, settings.data]);

  const factor = settings.data?.emissionFactorKgPerKwh ?? null;
  const failed = !!run && q.isError && !doc;
  const refetch = q.refetch;
  // One stable object per result, so the report view and its charts are not rebuilt on every render.
  return useMemo((): EnergyReportState => {
    if (failed) return { state: 'error', retry: () => void refetch() };
    if (!run || !doc) return { state: 'loading' };
    return { state: 'ready', doc, factor, cost };
  }, [run, doc, factor, cost, failed, refetch]);
}

/** Cost of a stored run, recomputed for its period (the document carries no cost). */
export function useStoredRunCost(doc: EnergyUsageReportDoc | null): CostTile {
  return useReportCost(
    doc
      ? {
          nodeIds: doc.sources
            .map((s) => s.id)
            .filter((id) => !id.startsWith('unassigned:'))
            .map((id) => (id.startsWith(RETIRED_PREFIX) ? id.slice(RETIRED_PREFIX.length) : id)),
          from: Date.parse(doc.period.from),
          to: Date.parse(doc.period.to),
        }
      : null,
  );
}
