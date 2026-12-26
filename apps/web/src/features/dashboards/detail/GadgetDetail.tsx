import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { PERIOD_LABELS, SITE_TIMEZONE, type GadgetDoc } from '@qtech-ems/contracts';
import { Button, Dialog, EmptyState, Select, Skeleton } from '@/design';
import { usePeriodCut } from '@/shared/api/queries';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { csvFileName, downloadCsv, toCsv, withCsvNote } from '../gadgets/csv';
import { sourceUnits, useSourceDevices } from '../gadgets/data';
import { BALANCE_MIDNIGHT_PRESETS } from '../v2/gadgets/registry';
import {
  getGadgetDefinition,
  hasNodeSources,
  resolveGadgetSources,
  resolveOptions,
  type ResolvedGadgetSources,
} from '../gadgets/registry';
import type { GadgetContext } from '../gadgets/types';
import {
  DETAIL_PERIODS,
  customProblem,
  defaultCustom,
  fromPreset,
  resolveDetailPeriod,
  weekCompareAllowed,
  type CustomRange,
  type DetailCompare,
  type DetailPeriodKey,
} from './detailPeriod';
import { fmtSiteDateTime } from './model';
import { detailMeasurement, detailSpecFor } from './registry';
import { trendsHref } from './trendsLink';
import type { DetailCtx, DetailModel, DetailResult } from './types';
import { DetailTable, SourceLinks, SummaryStrip } from './ui';
import './detail.css';

export interface GadgetDetailProps {
  gadget: GadgetDoc;
  /** Epoch ms; the detail refreshes it every minute on its own. */
  now?: number;
  onClose: () => void;
}

interface Controls {
  key: DetailPeriodKey;
  setKey: (k: DetailPeriodKey) => void;
  compare: DetailCompare;
  setCompare: (c: DetailCompare) => void;
  custom: CustomRange;
  setCustom: (c: CustomRange) => void;
  /** The gadget's dashboard period has no detail window yet (until the user picks one). */
  unsupportedPeriod: boolean;
}

function csvOf(model: DetailModel) {
  const keep = model.table.columns.map((c, i) => (c.render ? -1 : i)).filter((i) => i >= 0);
  const rows = model.table.rows.map((r) => keep.map((i) => r[i]));
  return {
    header: keep.map((i) => model.table.columns[i]!.label),
    rows: withCsvNote(rows, keep.length, model.table.csvNote),
  };
}

function Skeletons() {
  return (
    <div className="gd-state" aria-busy="true" aria-label="Loading">
      <Skeleton height={56} />
      <Skeleton height={300} />
      <Skeleton height={120} />
    </div>
  );
}

function Frame({
  gadget,
  unit,
  controls,
  period,
  sources,
  actions,
  onClose,
  children,
}: {
  gadget: GadgetDoc;
  unit: string | null;
  controls: Controls;
  period: ReturnType<typeof resolveDetailPeriod>;
  sources: ReactNode;
  actions: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const cut = useDetailCut(gadget.type, controls.key);
  const spec = detailSpecFor(gadget);
  const problem = controls.key === 'custom' ? customProblem(controls.custom) : null;
  const end = Math.min(period.now, period.current.to);
  const title = (
    <>
      {gadget.title}
      {unit && (
        <>
          {' '}
          <span className="gd-unit">{unit}</span>
        </>
      )}
    </>
  );
  const prevPeriod = resolveDetailPeriod(
    controls.key,
    period.now,
    'previous',
    controls.custom,
    cut,
  );
  return (
    <Dialog open title={title} onClose={onClose} className="gd-dialog">
      <div className="gd">
        <p className="gd-range">
          {period.label}
          {' · '}
          {fmtSiteDateTime(period.current.from)} to {fmtSiteDateTime(end)}
          {' · '}
          {SITE_TIMEZONE}
          {period.compareLabel && period.previous && (
            <>
              {' · '}
              {period.compareLabel} ({period.previous.label})
            </>
          )}
        </p>
        {sources}
        <div className="gd-controls">
          <label className="gd-ctl">
            <span>Period</span>
            <Select
              value={controls.key}
              onChange={(e) => controls.setKey(e.target.value as DetailPeriodKey)}
            >
              {DETAIL_PERIODS.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
            </Select>
          </label>
          {controls.key === 'custom' && (
            <>
              <label className="gd-ctl">
                <span>From</span>
                <input
                  className="q-input"
                  type="date"
                  value={controls.custom.from}
                  max={controls.custom.to}
                  onChange={(e) => controls.setCustom({ ...controls.custom, from: e.target.value })}
                />
              </label>
              <label className="gd-ctl">
                <span>To</span>
                <input
                  className="q-input"
                  type="date"
                  value={controls.custom.to}
                  min={controls.custom.from}
                  onChange={(e) => controls.setCustom({ ...controls.custom, to: e.target.value })}
                />
              </label>
            </>
          )}
          {spec.compare && (
            <label className="gd-ctl">
              <span>Compare</span>
              <Select
                value={controls.compare}
                onChange={(e) => controls.setCompare(e.target.value as DetailCompare)}
              >
                <option value="none">No comparison</option>
                <option value="previous">{prevPeriod.compareLabel ?? 'Previous period'}</option>
                {weekCompareAllowed(controls.key) && (
                  <option value="week">vs same day last week</option>
                )}
              </Select>
            </label>
          )}
          <div className="gd-actions">
            {actions}
            <Button size="sm" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
        {problem && (
          <p className="gd-problem" role="alert">
            {problem} Showing the last 7 days until the dates are valid.
          </p>
        )}
        <div className="gd-body">{children}</div>
      </div>
    </Dialog>
  );
}

/** Resolves sources, calls the view's hook, and draws the whole detail. */
function Resolved({
  gadget,
  now,
  onClose,
  resolved,
  siteId,
  controls,
}: {
  gadget: GadgetDoc;
  now: number;
  onClose: () => void;
  resolved: ResolvedGadgetSources;
  siteId: string | null;
  controls: Controls;
}) {
  const def = getGadgetDefinition(gadget.type);
  const spec = detailSpecFor(gadget);
  const valid = controls.key !== 'custom' || customProblem(controls.custom) === null;
  const cut = useDetailCut(gadget.type, controls.key);
  const custom = useMemo(
    () => (valid ? controls.custom : defaultCustom(now, cut)),
    [valid, controls.custom, now, cut],
  );
  const compare = !spec.compare
    ? 'none'
    : controls.compare === 'week' && !weekCompareAllowed(controls.key)
      ? 'previous'
      : controls.compare;
  const period = useMemo(
    () => resolveDetailPeriod(controls.key, now, compare, custom, cut),
    [controls.key, now, compare, custom, cut],
  );
  const options = useMemo(
    () => (def ? resolveOptions(def, gadget.options) : gadget.options),
    [def, gadget.options],
  );
  const ctx: GadgetContext = {
    gadget,
    period,
    options,
    measurement: detailMeasurement(gadget, gadget.measurement ?? def?.defaultMeasurement ?? ''),
    deviceIds: resolved.deviceIds,
    groups: resolved.groups,
    siteId,
    size: 'large',
  };
  const d: DetailCtx = { gadget, ctx, period };
  // The hook always runs (hook order); an unsupported starting period replaces its result.
  const hookResult: DetailResult = spec.hook(d);
  const result: DetailResult = controls.unsupportedPeriod
    ? {
        state: 'empty',
        title: 'Not available yet',
        reason: `The detail view has no window for "${PERIOD_LABELS[gadget.period]}" yet. Pick a period above.`,
      }
    : hookResult;
  const { devices } = useSourceDevices(ctx);
  const units = sourceUnits(ctx, devices);
  const model = result.state === 'ready' ? result.data : null;

  const sources = (
    <div className="gd-srcline">
      <span className="gd-srclabel">
        {resolved.deviceIds === null
          ? `All ${units.length} enabled meters`
          : `${units.length} ${units.length === 1 ? 'source' : 'sources'}`}
        {resolved.groups && resolved.groups.length === 1 && resolved.groups[0]!.mode !== 'device'
          ? `: ${resolved.groups[0]!.label}`
          : ''}
      </span>
      <SourceLinks units={units} />
    </div>
  );
  const actions = (
    <>
      {spec.trends && (
        <Link
          className="q-btn sm"
          to={trendsHref(ctx.measurement, resolved.deviceIds ?? devices.map((x) => x.id), period)}
        >
          Open in Trends
        </Link>
      )}
      <Button
        size="sm"
        disabled={!model}
        onClick={() => model && downloadCsv(csvFileName(gadget.title), toCsv(csvOf(model)))}
      >
        Export CSV
      </Button>
    </>
  );

  return (
    <Frame
      gadget={gadget}
      unit={model?.unit ?? null}
      controls={{ ...controls, compare }}
      period={period}
      sources={sources}
      actions={actions}
      onClose={onClose}
    >
      {result.state === 'loading' && <Skeletons />}
      {result.state === 'error' && (
        <div className="gd-state" role="alert">
          <EmptyState
            title="Could not load this view"
            description={result.message}
            action={
              result.retry && (
                <Button size="sm" onClick={result.retry}>
                  Try again
                </Button>
              )
            }
          />
        </div>
      )}
      {result.state === 'empty' && (
        <div className="gd-state">
          <EmptyState
            title={result.title ?? 'No data'}
            description={result.reason}
            action={result.action && <Link to={result.action.to}>{result.action.label}</Link>}
          />
        </div>
      )}
      {model && (
        <>
          <div className="gd-chartwrap">{model.chart}</div>
          <SummaryStrip items={model.summary} />
          {model.notes && model.notes.length > 0 && (
            <ul className="gd-notes">
              {model.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          {model.extra}
          <DetailTable spec={model.table} />
        </>
      )}
    </Frame>
  );
}

/** Ranges whose day or month bars the balance service still cuts at midnight. */
const BALANCE_MIDNIGHT: readonly string[] = [...BALANCE_MIDNIGHT_PRESETS, 'custom'];

/** The production-day cut of the detail view; the balance gadget keeps midnight where its bars would be part days. */
function useDetailCut(type: string, key: string) {
  const cut = usePeriodCut();
  return type === 'energy_balance' && BALANCE_MIDNIGHT.includes(key) ? undefined : cut;
}

function useControls(gadget: GadgetDoc, now: number): Controls {
  const cut = usePeriodCut();
  const start = fromPreset(gadget.period, gadget.compare);
  const [key, setKeyState] = useState<DetailPeriodKey>(start?.key ?? 'today');
  const [compare, setCompare] = useState<DetailCompare>(start?.compare ?? 'none');
  // until the user picks dates, the default follows the production day (the calendar may still be loading)
  const [picked, setCustom] = useState<CustomRange | null>(null);
  const custom = useMemo(() => picked ?? defaultCustom(now, cut), [picked, now, cut]);
  const [unsupportedPeriod, setUnsupported] = useState(start === null);
  const setKey = (k: DetailPeriodKey) => {
    setUnsupported(false);
    setKeyState(k);
  };
  return { key, setKey, compare, setCompare, custom, setCustom, unsupportedPeriod };
}

/** Node sources resolve through the hierarchy, which must load first. */
function WithHierarchy(props: {
  gadget: GadgetDoc;
  now: number;
  onClose: () => void;
  controls: Controls;
}) {
  const h = useHierarchy();
  const cut = useDetailCut(props.gadget.type, props.controls.key);
  const resolved = useMemo(
    () =>
      resolveGadgetSources(props.gadget.sources, h.data, {
        allMeters: getGadgetDefinition(props.gadget.type)?.allMeters,
      }),
    [props.gadget.sources, props.gadget.type, h.data],
  );
  if (h.isPending || (h.isError && props.gadget.sources.length > 0)) {
    const period = resolveDetailPeriod(
      props.controls.key,
      props.now,
      'none',
      props.controls.custom,
      cut,
    );
    return (
      <Frame
        gadget={props.gadget}
        unit={null}
        controls={props.controls}
        period={period}
        sources={null}
        actions={null}
        onClose={props.onClose}
      >
        {h.isError ? (
          <div className="gd-state" role="alert">
            <EmptyState
              title="Could not load the site hierarchy"
              action={
                <Button size="sm" onClick={() => void h.refetch()}>
                  Try again
                </Button>
              }
            />
          </div>
        ) : (
          <Skeletons />
        )}
      </Frame>
    );
  }
  return <Resolved {...props} resolved={resolved} siteId={h.data?.siteId ?? null} />;
}

/**
 * The gadget's detail view: a near-full-screen dialog (a full-screen sheet on phones) with the period
 * selector, compare, the underlying chart, a summary strip, the plotted data table and CSV export.
 */
export function GadgetDetail({ gadget, now: nowProp, onClose }: GadgetDetailProps) {
  const [now, setNow] = useState(() => nowProp ?? Date.now());
  useEffect(() => {
    if (nowProp !== undefined) return;
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, [nowProp]);
  const at = nowProp ?? now;
  const controls = useControls(gadget, at);
  const plain = useMemo(
    () =>
      resolveGadgetSources(gadget.sources, null, {
        allMeters: getGadgetDefinition(gadget.type)?.allMeters,
      }),
    [gadget.sources, gadget.type],
  );
  if (!getGadgetDefinition(gadget.type)) return null;
  const allMeters = getGadgetDefinition(gadget.type)?.allMeters;
  return hasNodeSources(gadget.sources) && !(allMeters && gadget.sources.length === 0) ? (
    <WithHierarchy gadget={gadget} now={at} onClose={onClose} controls={controls} />
  ) : (
    <Resolved
      gadget={gadget}
      now={at}
      onClose={onClose}
      resolved={plain}
      siteId={null}
      controls={controls}
    />
  );
}
