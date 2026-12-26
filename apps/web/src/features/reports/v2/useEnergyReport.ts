import { useCallback, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  SUB_HOUR_DAY_START_MESSAGE,
  averageBasis,
  periodNeedsSubHourData,
  type CostResponse,
  type EnergyUsageReportDoc,
  type HeldReportNotes,
  type PeriodCut,
  isFromFeedersNote,
  isNoMoneyNote,
  notesOfTotal,
  retiredIdsForWindow,
} from '@qtech-ems/contracts';
import { toSiteIso } from '@/features/energy/model';
import { useEnergyAverage } from '@/features/energy/useEnergyAverage';
import {
  buildEnergyUsageReport,
  REPORT_TAG,
  type ReportPreset,
} from '@/features/reports/energy-usage/model';
import { request } from '@/shared/api/client';
import { useCalendarCut, useSiteSettings } from '@/shared/api/queries';
import { useNodeEnergy } from '@/shared/api/energyQueries';
import type { EnergyGrain } from '@/shared/api/types';
import {
  RETIRED_PREFIX,
  UNASSIGNED_PREFIX,
  pruneNested,
  resolveSources,
  selectionOverlaps,
  useHierarchy,
  feederNotesOf,
  type HierarchyIndex,
  type ResolvedSource,
  countedIncomers,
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
  /** The site calendar when the period is cut on the production day (F-1c), else null: days and months are cut on it. */
  cut?: PeriodCut | null;
  rollup: EnergyGrain;
  generatedBy: string;
}

/** Fixture-mode extension of the cost answer (amounts that ride along while no tariff is set). */
type CostAnswer = CostResponse & { sample?: Pick<CostResponse, 'totals'> };

type CostQuery = { nodeIds: string[]; from: number; to: number };

/** As the report files word it (API `held-report-note.ts`), when the held readings cannot be read. */
const HELD_NOTE_FAILED =
  'Could not check for held energy readings, so this total may leave energy out.';

/**
 * The note lines on held energy readings of a run (C-1), counted and worded on the server. Asked once per run, so
 * the report on screen, its CSV and the saved run keep what was true when it was made. Null while it is loading.
 */
function useHeldReportNotes(
  run: RunParams | null,
  deviceIds: string[] | null,
  made: boolean,
): string[] | null {
  const q = useQuery({
    queryKey: ['report-held', run?.id, run?.from, run?.to, deviceIds] as const,
    queryFn: ({ signal }) =>
      request<HeldReportNotes>(
        '/energy-guard/report-notes',
        { deviceIds: deviceIds!.join(','), from: toSiteIso(run!.from), to: toSiteIso(run!.to) },
        { signal },
      ),
    enabled: !made && !!run && !!deviceIds?.length,
    staleTime: Infinity,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
  });
  return useMemo(() => {
    if (!run || !deviceIds) return null;
    if (deviceIds.length === 0) return [];
    if (q.isError) return [HELD_NOTE_FAILED];
    return q.data ? (q.data.notes ?? []) : null;
  }, [run, deviceIds, q.data, q.isError]);
}

/**
 * The notes of a run with "from feeders" said for its own sources only: the API's warnings are the whole site's.
 */
export function withFeederNotes(
  notes: readonly string[],
  sources: readonly ResolvedSource[],
  index: HierarchyIndex,
): string[] {
  return [...feederNotesOf(sources, index), ...notes.filter((n) => !isFromFeedersNote(n))];
}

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
    const partial = data.warnings
      ?.find((w) => w.startsWith('The total is partial:'))
      ?.replace('The total is', 'The energy cost is');
    // cost up to the date an incomer was lost, or none at all
    const money = data.warnings?.filter(isNoMoneyNote) ?? [];
    const flag = { ...(partial ? { partial } : {}), ...(money.length ? { money } : {}) };
    if (data.configured && data.totals.total !== null)
      return { state: 'value', total: data.totals.total, note: '', ...flag };
    const sample = data.sample?.totals.total;
    if (!data.configured && sample != null)
      return { state: 'value', total: sample, note: 'example tariff', ...flag };
    if (data.configured && money.length) return { state: 'noIncomer', note: money.join(' ') };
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

export type EnergyReportState =
  | { state: 'loading' }
  /** The period cannot be built from the hourly readings, so nothing is asked for; `message` says why. */
  | { state: 'blocked'; message: string }
  | { state: 'error'; retry: () => void; tooBig: string | null }
  | {
      state: 'ready';
      doc: EnergyUsageReportDoc;
      factor: number | null;
      cost: CostTile;
      /** The ticked meters overlapped and were counted once. */
      overlap: boolean;
    };

/** A report as it was made: what is shown, downloaded as CSV and saved from then on. */
interface Made {
  runId: number;
  siteId: string | undefined;
  doc: EnergyUsageReportDoc;
  factor: number | null;
  /** Null until the cost call has answered. */
  cost: CostTile | null;
}

/**
 * Generates the Energy Usage report of a run: node energy from `GET /energy/nodes` (the one source of every
 * energy figure), the sources resolved by the shared resolver (empty = the site total meter, an ancestor wins,
 * retired meters are never counted) and the cost tile.
 *
 * A run is made once. From then on nothing is asked for again and nothing on it changes, even for a period that is
 * still running: the figures stay those of its "Generated" time and of its notes.
 */
export function useEnergyReport(run: RunParams | null): EnergyReportState {
  const { siteId, site, isLoading: sitesLoading } = useActiveSite();
  const hier = useHierarchy(siteId);
  const settings = useSiteSettings(siteId);
  const [kept, setKept] = useState<Made | null>(null);
  const made = kept && run && kept.runId === run.id && kept.siteId === siteId ? kept : null;
  const q = useNodeEnergy(
    run && !made
      ? {
          siteId,
          tagKey: REPORT_TAG,
          from: toSiteIso(run.from),
          to: toSiteIso(run.to),
          grain: run.rollup,
          cut: run.cut ?? null,
          productionMonths: true,
        }
      : null,
    { refetchMs: false },
  );
  // an incomer counts up to its retirement date, as in the server's report (F-11)
  const index = useMemo(
    () => (run && hier.index ? countedIncomers(hier.index, run.from, run.to) : hier.index),
    [run, hier.index],
  );
  const selection = useMemo(() => {
    if (!run || !index) return null;
    if (run.selection.length > 0) return pruneNested(run.selection, index);
    return index.root ? [index.root.id] : [];
  }, [run, index]);

  // The time with data the average divides by is counted on the server (`GET /energy/average`, energyAverage.ts), up
  // to the time the report was made; the same calculation as the Energy page and the report files.
  const cut = useCalendarCut();
  const averageIds = useMemo(() => {
    if (!run || !index || !selection || !q.data) return [];
    const have = new Set(
      q.data.devices.filter((d) => d.tagKey === REPORT_TAG).map((d) => d.deviceId),
    );
    const ids = resolveSources(selection, index, {
      unassigned: hier.data?.unassigned,
    }).flatMap((s) => s.deviceIds);
    return [...new Set(ids)].filter((id) => have.has(id)).sort();
  }, [run, index, hier.data, selection, q.data]);
  const avg = useEnergyAverage({
    siteId,
    deviceIds: averageIds,
    tagKey: REPORT_TAG,
    from: run?.from ?? 0,
    to: run?.to ?? 0,
    unit: run?.rollup ?? 'day',
    now: run?.now ?? 0,
    enabled: !made && !!run && !sitesLoading,
    refetchMs: false,
  });

  // every meter the figures are made from, one with no reading included
  const heldIds = useMemo(() => {
    if (!run || !index || !selection) return null;
    const ids = resolveSources(selection, index, {
      unassigned: hier.data?.unassigned,
    }).flatMap((s) => s.deviceIds);
    return [...new Set(ids)].sort();
  }, [run, index, hier.data, selection]);
  const heldNotes = useHeldReportNotes(run, heldIds, !!made);

  const ready =
    !!run &&
    !!q.data &&
    !q.isPlaceholderData &&
    !q.isFetching &&
    !!hier.data &&
    !settings.isPending &&
    cut.settled &&
    !avg.pending &&
    heldNotes !== null &&
    !avg.isError;

  const cost = useReportCost(
    !made?.cost && (ready || made) && run && selection
      ? costQuery(run.selection, selection, run.from, run.to)
      : null,
  );

  const doc = useMemo(() => {
    if (!ready || !run || !q.data || !index || !selection) return null;
    const sources = resolveSources(selection, index, { unassigned: hier.data?.unassigned });
    const built = buildEnergyUsageReport({
      data: q.data,
      average:
        avg.basis ??
        averageBasis({
          unit: run.rollup,
          meters: [],
          from: run.from,
          to: run.to,
          now: run.now,
          cut: { rules: cut.rules, timeZone: cut.timeZone },
        }),
      sources,
      siteId: siteId ?? null,
      siteName: site?.name ?? siteId ?? 'Site',
      generatedBy: run.generatedBy,
      now: run.now,
      preset: run.preset as ReportPreset,
      range: { from: run.from, to: run.to, ...(run.cut ? { cut: run.cut, cutMonths: true } : {}) },
      rollup: run.rollup,
      includeQuality: true,
      emissionFactorKgPerKwh: settings.data?.emissionFactorKgPerKwh ?? null,
    });
    built.period.label = presetText(run.preset);
    const picked = run.selection.length > 0 ? sources.map((s) => s.selectionId) : [];
    // the meters that count for no part of the period, as the server's report leaves them out
    const out = retiredIdsForWindow((hier.index ?? index).retired, run.from, run.to);
    built.notes = [
      ...heldNotes,
      ...withFeederNotes(
        notesOfTotal(built.notes, [...index.byId.values()], picked, out),
        sources,
        index,
      ),
    ];
    // The selection was pruned above, so the source totals may be added when no meter is read twice. Stored with
    // the run: a saved run is judged on this, never on today's plant tree.
    const read = sources.flatMap((s) => s.deviceIds);
    if (new Set(read).size === read.length) built.sourcesDisjoint = true;
    if (run.selection.length === 0 && built.sources[0]) {
      const s = sources[0]!;
      const meter = s.mode === 'total' ? index.deviceNames.get(s.deviceIds[0]!) : undefined;
      built.sources[0] = {
        ...built.sources[0],
        label: `Site total (${meter ?? `sum of ${s.meterCount} meters`})`,
      };
    }
    return built;
  }, [
    ready,
    heldNotes,
    hier.index,
    run,
    q.data,
    avg.basis,
    cut.rules,
    cut.timeZone,
    index,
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
  // kept during the render, so no frame shows the report changing
  if (run && !made && doc) setKept({ runId: run.id, siteId, doc, factor, cost: null });
  if (made && !made.cost && cost.state !== 'loading') setKept({ ...made, cost });
  const shownDoc = made?.doc ?? doc;
  const shownFactor = made ? made.factor : factor;
  const shownCost = made?.cost ?? cost;
  const failed = !!run && (q.isError || avg.isError) && !shownDoc;
  const refetch = q.refetch;
  const retryAverage = avg.retry;
  const nodesFailed = q.isError;
  // Stable while nothing changes, so the object below (and the view and charts built from it) is too.
  const retry = useCallback(() => {
    if (nodesFailed) void refetch();
    retryAverage();
  }, [nodesFailed, refetch, retryAverage]);
  const tooBig = avg.tooBig;
  // One stable object per result, so the report view and its charts are not rebuilt on every render.
  const blocked = !!run?.cut && periodNeedsSubHourData(run.cut, run.from, run.to);
  return useMemo((): EnergyReportState => {
    if (blocked) return { state: 'blocked', message: SUB_HOUR_DAY_START_MESSAGE };
    if (failed) return { state: 'error', retry, tooBig };
    if (!run || !shownDoc) return { state: 'loading' };
    return { state: 'ready', doc: shownDoc, factor: shownFactor, cost: shownCost, overlap };
  }, [run, shownDoc, shownFactor, shownCost, overlap, failed, retry, tooBig, blocked]);
}

/**
 * The cost a run stores with it: its total at the rates of the day it was made. Omitted (so a reopened run
 * recomputes) while loading, for unassigned meters, when the cost call failed, and for an "example tariff" figure.
 */
export function costSnapshot(tile: CostTile, now: number): EnergyUsageReportDoc['cost'] {
  if (tile.state === 'value' && tile.note === 'example tariff') return undefined;
  if (tile.state === 'value')
    return {
      totalPkr: tile.total,
      partial: !!(tile.partial || tile.money),
      computedAt: toSiteIso(now),
    };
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
