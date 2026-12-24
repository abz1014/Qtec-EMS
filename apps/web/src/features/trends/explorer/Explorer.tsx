import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { TrendDocSchema } from '@qtech-ems/contracts';
import { usePeriodCut } from '@/shared/api/queries';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { useScopedTags } from '@/shared/hierarchy/TagPicker';
import { useMeterHealth } from '@/shared/live/useMeterState';
import { useLibraryItem } from '@/shared/library/useLibrary';
import { EnergyByMeter } from '../v2/EnergyByMeter';
import type { TrendPeriodId } from '../v2/model';
import { ChartPanel } from './ChartPanel';
import {
  docToExplorer,
  isSiteSelection,
  resolveEntities,
  selFromDevices,
  siteRoot,
} from './entities';
import { MeterTree } from './MeterTree';
import {
  drawnMeterIds,
  paramGroups,
  presetsFor,
  presetTags,
  type EntityIn,
  type Preset,
} from './model';
import { ParamPicker } from './ParamPicker';
import {
  buildExplorerSearch,
  parseExplorerUrl,
  pathForPreset,
  ROUTE_PRESET,
  type ExplorerState,
} from './urlState';
import { useWiring } from './useWiring';
import './explorer.css';

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

type Step = 0 | 1 | 2;
const STEPS = ['1 Meters', '2 Preset', '3 Chart'] as const;

/**
 * The Trends explorer (T-1): level 1 the meter tree, level 2 the presets of what is selected, level 3 the parameters
 * of the selected meters and the chart. All state is in the URL (see urlState.ts); the page reads it on every render
 * and writes every change back, so links, reloads and the Back button reproduce the view.
 */
export function Explorer() {
  const { pathname, search } = useLocation();
  const nav = useNavigate();
  // an old link's custom dates run from day start to day start (owner answer C3)
  const cut = usePeriodCut();
  const state = useMemo(() => parseExplorerUrl(pathname, search, cut), [pathname, search, cut]);
  // A link that already says what to draw opens on the chart; a bare /trends/new starts at the tree.
  const [step, setStep] = useState<Step>(() => {
    const s = parseExplorerUrl(pathname, search);
    const named =
      s.sel.length > 0 || s.legacyMeters.length > 0 || s.preset || s.tags || s.doc || s.win;
    return named ? 2 : 0;
  });
  const h = useHierarchy();
  const root = siteRoot(h.data);

  // ---- selection (an old `meters=` link names device ids; they are mapped once the hierarchy is here)
  const legacy = useMemo(
    () =>
      h.data && state.legacyMeters.length > 0 ? selFromDevices(state.legacyMeters, h.data) : null,
    [h.data, state.legacyMeters],
  );
  const sel = useMemo(
    () => (state.sel.length > 0 ? state.sel : (legacy?.sel ?? [])),
    [state.sel, legacy],
  );
  const siteMode = isSiteSelection(sel, h.data);
  const { entities, notes: entityNotes } = useMemo(
    () => resolveEntities(sel, h.data),
    [sel, h.data],
  );
  const deviceIds = useMemo(() => entities.map((e) => e.deviceId), [entities]);

  // ---- tags of the selected meters, wiring and health
  const scoped = useScopedTags(deviceIds);
  // A chart draws at most MAX_SERIES series and a meter gives at least one, so only the first MAX_SERIES meters can be
  // drawn: no wiring request goes out for the others.
  const drawnIds = useMemo(() => drawnMeterIds(deviceIds), [deviceIds]);
  const wiring = useWiring(drawnIds);
  const health = useMeterHealth();
  const allThreeWire = drawnIds.length > 0 && drawnIds.every((d) => wiring.get(d) === 3);
  const groups = useMemo(
    () =>
      paramGroups(
        scoped.tags.map((t) => ({ key: t.key, unit: t.unit, count: t.count })),
        scoped.total,
        allThreeWire,
      ),
    [scoped.tags, scoped.total, allThreeWire],
  );
  const have = useMemo(() => new Set(groups.flatMap((g) => g.tags.map((t) => t.key))), [groups]);
  const tagUnits = useMemo(
    () => new Map(groups.flatMap((g) => g.tags.map((t) => [t.key, t.unit] as const))),
    [groups],
  );

  // ---- preset and ticked tags
  const available = presetsFor(siteMode);
  const preset: Preset | undefined =
    (state.preset ? available.find((x) => x.id === state.preset) : undefined) ?? available[0];
  const presetKeys = useMemo(() => (preset ? presetTags(preset, have) : []), [preset, have]);
  const tagsRaw = state.tags ?? presetKeys;
  const ready = !scoped.isPending && entities.length > 0;
  const tags = ready ? tagsRaw.filter((k) => have.has(k)) : tagsRaw;
  const lostTags = ready && state.tags ? state.tags.filter((k) => !have.has(k)) : [];
  const activePreset =
    state.tags === null || (preset && sameSet(tags, presetKeys)) ? preset : undefined;
  const energyByMeter = siteMode && preset?.id === 'energy-meter';
  const range = state.range;

  // ---- writing the state back to the URL
  const current = useRef<ExplorerState>(state);
  current.current = state;
  const commit = useCallback(
    (patch: Partial<ExplorerState>, replace = false) => {
      const next = { ...current.current, sel, ...patch };
      const site = isSiteSelection(next.sel, h.data);
      const presetNext = presetsFor(site).some((x) => x.id === next.preset)
        ? next.preset
        : (presetsFor(site)[0]?.id ?? null);
      const path = site ? pathForPreset(presetNext) : '/trends/new';
      const routeId = path.split('/').pop() ?? 'new';
      const routePreset = Object.hasOwn(ROUTE_PRESET, routeId) ? ROUTE_PRESET[routeId]! : null;
      const q = buildExplorerSearch(
        { ...next, preset: presetNext },
        new URLSearchParams(
          [...new URLSearchParams(search)].filter(([k]) => k === 'ui' || k === 'fixture'),
        ),
        routePreset,
      );
      const s = q.toString();
      nav({ pathname: path, search: s ? `?${s}` : '' }, { replace });
    },
    [h.data, nav, search, sel],
  );

  // a saved trend opened for editing fills the state once (and again when it changes elsewhere)
  const item = useLibraryItem(state.doc);
  const stored = item.data?.kind === 'trend' ? item.data : null;
  const parsed = stored ? TrendDocSchema.safeParse(stored.doc) : null;
  const docState = parsed?.success && h.data ? docToExplorer(parsed.data, h.data) : null;
  const appliedDoc = useRef<string | null>(null);
  useEffect(() => {
    if (!stored || !docState) return;
    const key = `${stored.id}@${stored.revision}`;
    if (appliedDoc.current === key) return;
    appliedDoc.current = key;
    commit(
      {
        sel: docState.sel,
        tags: docState.tags,
        range: docState.range,
        win: docState.win,
        preset: null,
      },
      true,
    );
  }, [stored, docState, commit]);
  const editing =
    stored && docState ? { id: stored.id, name: stored.name, revision: stored.revision } : null;

  const pick = (next: string[]) => {
    // leaving the site node for a meter (or back) starts that kind's first preset
    const wasSite = isSiteSelection(sel, h.data);
    const nowSite = isSiteSelection(next, h.data);
    commit({
      sel: next.length === 1 && root && next[0] === root.id ? [] : next,
      tags: null,
      ...(wasSite === nowSite ? {} : { preset: null }),
      legacyMeters: [],
    });
  };
  // Energy by Meter opens on its own default (a week) when it is picked; every other preset keeps the range.
  const choosePreset = (id: string) =>
    commit({
      preset: id,
      tags: null,
      ...(id === 'energy-meter' && preset?.id !== 'energy-meter'
        ? { range: 'last_7d' as const, win: null }
        : {}),
    });
  const toggleTag = (key: string, on: boolean) =>
    commit(
      { tags: on ? [...tags.filter((k) => k !== key), key] : tags.filter((k) => k !== key) },
      true,
    );
  const setRange = (r: TrendPeriodId) =>
    commit({ range: r, win: r === 'window' ? state.win : null }, true);

  const chartEntities: EntityIn[] = entities;
  const notes = [
    ...state.notes,
    ...entityNotes,
    ...(legacy && legacy.dropped > 0
      ? [
          `${legacy.dropped} meter${legacy.dropped === 1 ? '' : 's'} from the link ${legacy.dropped === 1 ? 'is' : 'are'} no longer available and ${legacy.dropped === 1 ? 'was' : 'were'} left out.`,
        ]
      : []),
    ...(lostTags.length > 0
      ? [
          `${lostTags.length} parameter${lostTags.length === 1 ? '' : 's'} of the link ${lostTags.length === 1 ? 'is' : 'are'} not reported by these meters and ${lostTags.length === 1 ? 'was' : 'were'} left out.`,
        ]
      : []),
    ...(item.isError && state.doc ? ['The saved trend could not be loaded.'] : []),
    ...(stored && parsed?.success && !docState
      ? [
          `"${stored.name}" can only be viewed in the trend viewer: it uses settings this page cannot show or edit. The chart below is a new, unsaved trend.`,
        ]
      : []),
  ];

  const title = energyByMeter ? 'Energy by Meter' : activePreset ? activePreset.label : 'New trend';
  const trendId = siteMode && preset ? pathForPreset(preset.id).split('/').pop()! : 'new';

  return (
    <div className="trx" data-step={step}>
      <nav className="trx-steps" aria-label="Steps">
        {STEPS.map((label, i) => (
          <button
            key={label}
            type="button"
            className="trends-btn"
            aria-current={step === i ? 'step' : undefined}
            onClick={() => setStep(i as Step)}
          >
            {label}
          </button>
        ))}
      </nav>
      <section className="trx-p trx-meters" aria-labelledby="trx-h-meters">
        <h2 id="trx-h-meters" className="trx-h">
          Meters
        </h2>
        <MeterTree
          value={sel.length > 0 ? sel : root ? [root.id] : []}
          onChange={pick}
          showRetired={state.showRetired}
          onShowRetired={(on) => commit({ showRetired: on }, true)}
        />
        <button type="button" className="trends-btn trx-next" onClick={() => setStep(1)}>
          Next: preset
        </button>
      </section>
      <section className="trx-p trx-presets" aria-labelledby="trx-h-presets">
        <h2 id="trx-h-presets" className="trx-h">
          {siteMode ? 'Site presets' : 'Meter presets'}
        </h2>
        <ul className="trx-list">
          {available.map((x) => (
            <li key={x.id}>
              <button
                type="button"
                className="trx-preset"
                aria-pressed={activePreset?.id === x.id}
                onClick={() => {
                  choosePreset(x.id);
                  setStep(2);
                }}
              >
                {x.label}
              </button>
            </li>
          ))}
        </ul>
        {activePreset === undefined && (
          <p className="trx-hint">Custom: parameters changed from the preset.</p>
        )}
        <button type="button" className="trends-btn trx-next" onClick={() => setStep(2)}>
          Next: chart
        </button>
      </section>
      <section className="trx-p trx-chart" aria-labelledby="trx-h-chart">
        <h2 id="trx-h-chart" className="trx-h sr-only">
          Parameters and chart
        </h2>
        {energyByMeter ? (
          <div className="trx-energy">
            <EnergyByMeter period={range} window={state.win} onPeriod={(r) => setRange(r)} />
          </div>
        ) : (
          <>
            <div className="trx-params" role="group" aria-labelledby="trx-h-params">
              <h3 id="trx-h-params" className="trx-h">
                Parameters
              </h3>
              <ParamPicker
                groups={groups}
                selected={tags}
                total={scoped.total}
                pending={scoped.isPending && entities.length > 0}
                failed={scoped.failed}
                onToggle={toggleTag}
                onClear={() => commit({ tags: [] }, true)}
              />
            </div>
            <div className="trx-plot">
              <ChartPanel
                entities={chartEntities}
                notes={notes}
                viewerLink={
                  stored && parsed?.success && !docState
                    ? {
                        to: `/trends/my/${encodeURIComponent(stored.id)}`,
                        text: 'Open the saved trend in the viewer',
                      }
                    : null
                }
                pending={h.isPending}
                preset={activePreset ?? preset}
                tags={tags}
                tagUnits={tagUnits}
                wiring={wiring}
                health={health}
                range={range}
                win={state.win}
                mark={state.mark}
                band={state.band}
                editing={editing}
                title={title}
                trendId={trendId}
                onRange={setRange}
              />
            </div>
          </>
        )}
      </section>
    </div>
  );
}
