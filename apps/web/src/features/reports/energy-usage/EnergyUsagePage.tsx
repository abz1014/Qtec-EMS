import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { averageBasis } from '@qtech-ems/contracts';
import { Button, EmptyState, Field, Panel, Segmented, Skeleton, TextInput } from '@/design';
import { useAuth } from '@/app/auth';
import { toDateInput, toSiteIso } from '@/features/energy/model';
import { useEnergyAverage } from '@/features/energy/useEnergyAverage';
import { useCalendarCut, useSiteSettings } from '@/shared/api/queries';
import { useNodeEnergy } from '@/shared/api/energyQueries';
import type { EnergyGrain } from '@/shared/api/types';
import { SourcesPicker, resolveSources, useHierarchy } from '@/shared/hierarchy';
import { useCreateLibraryItem } from '@/shared/library/useLibrary';
import { useActiveSite } from '@/shared/site';
import {
  REPORT_PRESETS,
  REPORT_TAG,
  buildEnergyUsageReport,
  defaultRollup,
  reportRange,
  rollupAllowed,
  runName,
  type ReportPreset,
} from './model';
import { ReportView } from './ReportView';

const ROLLUPS: { value: EnergyGrain; label: string }[] = [
  { value: 'hour', label: 'Hour' },
  { value: 'day', label: 'Day' },
  { value: 'month', label: 'Month' },
];

interface Snapshot {
  id: number;
  now: number;
  selection: string[];
  preset: ReportPreset;
  from: number;
  to: number;
  rollup: EnergyGrain;
  includeQuality: boolean;
}

/** Parameters, Generate, and the result. A generated run is saved to Saved Reports (library kind report). */
export function EnergyUsagePage() {
  const { siteId, site, isLoading: sitesLoading } = useActiveSite();
  const { me, can } = useAuth();
  const hier = useHierarchy(siteId);
  const [selection, setSelection] = useState<string[]>([]);
  const [preset, setPreset] = useState<ReportPreset>('month');
  const [rollup, setRollup] = useState<EnergyGrain>('day');
  const [customFrom, setCustomFrom] = useState(() => toDateInput(Date.now() - 6 * 86_400_000));
  const [customTo, setCustomTo] = useState(() => toDateInput(Date.now()));
  const [includeQuality, setQuality] = useState(true);
  const [snap, setSnap] = useState<Snapshot | null>(null);

  const range = useMemo(
    () => reportRange(preset, Date.now(), { from: customFrom, to: customTo }),
    [preset, customFrom, customTo],
  );
  const effRollup: EnergyGrain = rollupAllowed(range, rollup) ? rollup : 'day';
  const problem = !siteId
    ? 'Choose a site first'
    : selection.length === 0
      ? 'Pick at least one source'
      : !range
        ? 'The end date must not be before the start date'
        : null;

  const q = useNodeEnergy(
    snap
      ? {
          siteId,
          tagKey: REPORT_TAG,
          from: toSiteIso(snap.from),
          to: toSiteIso(snap.to),
          grain: snap.rollup,
        }
      : null,
  );
  const settings = useSiteSettings(siteId);
  // The time with data the average divides by is counted on the server (`GET /energy/average`, energyAverage.ts), up
  // to the time the report was made; the same calculation as the other report page and the Energy page.
  const cut = useCalendarCut();
  const sources = useMemo(
    () =>
      snap && hier.index
        ? resolveSources(snap.selection, hier.index, { unassigned: hier.data?.unassigned })
        : [],
    [snap, hier.index, hier.data],
  );
  const averageIds = useMemo(() => {
    if (!snap || !q.data) return [];
    const have = new Set(
      q.data.devices.filter((d) => d.tagKey === REPORT_TAG).map((d) => d.deviceId),
    );
    return [...new Set(sources.flatMap((s) => s.deviceIds))].filter((id) => have.has(id)).sort();
  }, [snap, q.data, sources]);
  const avg = useEnergyAverage({
    siteId,
    deviceIds: averageIds,
    tagKey: REPORT_TAG,
    from: snap?.from ?? 0,
    to: snap?.to ?? 0,
    unit: snap?.rollup ?? 'day',
    now: snap?.now ?? 0,
    enabled: !!snap && !sitesLoading,
    refetchMs: false,
  });
  const ready =
    !!snap &&
    !!q.data &&
    !q.isPlaceholderData &&
    !q.isFetching &&
    !!hier.data &&
    !settings.isPending &&
    cut.settled &&
    !avg.pending &&
    !avg.isError;

  const doc = useMemo(() => {
    if (!ready || !snap || !q.data || !hier.index) return null;
    return buildEnergyUsageReport({
      data: q.data,
      average:
        avg.basis ??
        averageBasis({
          unit: snap.rollup,
          meters: [],
          from: snap.from,
          to: snap.to,
          now: snap.now,
          cut: { rules: cut.rules, timeZone: cut.timeZone },
        }),
      sources,
      siteId: siteId ?? null,
      siteName: site?.name ?? siteId ?? 'Site',
      generatedBy: me?.user.displayName ?? 'Unknown',
      now: snap.now,
      preset: snap.preset,
      range: { from: snap.from, to: snap.to },
      rollup: snap.rollup,
      includeQuality: snap.includeQuality,
      emissionFactorKgPerKwh: settings.data?.emissionFactorKgPerKwh ?? null,
    });
  }, [
    ready,
    snap,
    q.data,
    avg.basis,
    cut.rules,
    cut.timeZone,
    sources,
    hier.index,
    siteId,
    site,
    me,
    settings.data,
  ]);

  // Save each generated run once.
  const create = useCreateLibraryItem();
  const savedFor = useRef(0);
  const mayStore = can('library.write.private');
  useEffect(() => {
    if (!doc || !snap || !mayStore || savedFor.current === snap.id) return;
    savedFor.current = snap.id;
    create.mutate({
      kind: 'report',
      scope: 'private',
      siteId,
      name: runName(doc),
      folder: 'Energy usage',
      doc,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per run
  }, [doc, snap, mayStore, siteId]);

  const generate = () => {
    if (problem || !range) return;
    setSnap({
      id: (snap?.id ?? 0) + 1,
      now: Date.now(),
      selection: [...selection],
      preset,
      from: range.from,
      to: range.to,
      rollup: effRollup,
      includeQuality,
    });
  };

  const status = !doc ? null : !mayStore ? (
    <span className="text-xs text-muted" role="status">
      Not saved: your role cannot save reports.
    </span>
  ) : create.isError ? (
    <span className="text-xs text-bad-text" role="alert">
      This run could not be saved to Saved Reports.
    </span>
  ) : create.isSuccess ? (
    <span className="text-xs text-muted" role="status">
      Saved.{' '}
      <Link to="/saved-reports" className="underline">
        Open Saved Reports
      </Link>
    </span>
  ) : (
    <span className="text-xs text-muted" role="status">
      Saving to Saved Reports
    </span>
  );

  return (
    <div className="space-y-5">
      <div className="q-noprint">
        <p className="text-xs text-muted">
          <Link to="/reports" className="underline">
            Reports
          </Link>
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">Energy usage</h1>
        <p className="text-sm text-muted">Classic (midnight days)</p>
      </div>

      <Panel title="Parameters" className="q-noprint">
        <form
          className="q-rpt-form"
          onSubmit={(e) => {
            e.preventDefault();
            generate();
          }}
        >
          <div>
            <p className="mb-1 text-xs font-semibold text-muted">Sources</p>
            <div className="q-rpt-pick">
              <SourcesPicker
                siteId={siteId}
                value={selection}
                onChange={setSelection}
                label="Sources"
              />
            </div>
          </div>
          <div className="q-rpt-row">
            <div>
              <p id="rpt-period-l" className="mb-1 text-xs font-semibold text-muted">
                Period
              </p>
              <div className="q-rpt-seg">
                <Segmented
                  aria-label="Period"
                  value={preset}
                  options={REPORT_PRESETS.map((p) => ({ value: p.key, label: p.label }))}
                  onChange={(p) => {
                    setPreset(p);
                    if (p !== 'custom') setRollup(defaultRollup(p));
                  }}
                />
              </div>
            </div>
            {preset === 'custom' && (
              <>
                <Field label="From">
                  <TextInput
                    type="date"
                    value={customFrom}
                    max={customTo}
                    onChange={(e) => setCustomFrom(e.target.value)}
                  />
                </Field>
                <Field label="To (inclusive)">
                  <TextInput
                    type="date"
                    value={customTo}
                    min={customFrom}
                    onChange={(e) => setCustomTo(e.target.value)}
                  />
                </Field>
              </>
            )}
          </div>
          <div className="q-rpt-row">
            <div>
              <p className="mb-1 text-xs font-semibold text-muted">Rollup</p>
              <Segmented
                aria-label="Rollup"
                value={effRollup}
                options={ROLLUPS.map((r) => ({
                  ...r,
                  disabled: !rollupAllowed(range, r.value),
                  title: !rollupAllowed(range, r.value)
                    ? 'Hourly rollup is limited to 62 days'
                    : undefined,
                }))}
                onChange={setRollup}
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={includeQuality}
                onChange={(e) => setQuality(e.target.checked)}
              />
              Include data-quality notes
            </label>
          </div>
          <div className="q-rpt-row">
            <Button type="submit" variant="primary" disabledReason={problem ?? undefined}>
              Generate report
            </Button>
          </div>
        </form>
      </Panel>

      {snap && !doc && !q.isError && !avg.isError && (
        <div aria-busy="true" aria-label="Generating report">
          <Skeleton height={256} />
        </div>
      )}
      {snap && (q.isError || avg.isError) && (
        <Panel>
          <EmptyState
            as="h2"
            title="The report could not be generated"
            description={
              avg.tooBig && !q.isError
                ? avg.tooBig
                : 'The energy service did not answer. Try again in a moment.'
            }
            action={
              avg.tooBig && !q.isError ? undefined : (
                <Button
                  onClick={() => {
                    if (q.isError) void q.refetch();
                    avg.retry();
                  }}
                >
                  Try again
                </Button>
              )
            }
          />
        </Panel>
      )}
      {doc && (
        <Panel className="q-rpt-panel">
          <ReportView doc={doc} actions={status} />
        </Panel>
      )}
    </div>
  );
}
