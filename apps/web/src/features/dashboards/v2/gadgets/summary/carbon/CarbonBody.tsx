import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { toSiteIso, unallocatedExcludedNote, unallocatedOfEnergy } from '@qtech-ems/contracts';
import { fmtNumber } from '@/shared/lib/format';
import { useActiveSite } from '@/shared/site';
import { useSiteSettings } from '@/shared/api/queries';
import {
  NO_SOURCES,
  lifecycle,
  useGadgetEnergy,
  useSourceDevices,
} from '@/features/dashboards/gadgets/data';
import type { GadgetContext } from '@/features/dashboards/gadgets/types';
import type { V2GadgetProps } from '../../registry';
import { SumState, usePublishCsv, useResolvedPeriod } from '../shared';
import { CARBON_TAG, buildCarbon } from './model';
import '../summary.css';

/** The mockup's leaf icon. */
const LEAF = (
  <svg viewBox="0 0 120 120" width="100%" height="100%" aria-hidden="true">
    <path
      d="M18 74C14 38 40 14 88 12c6 0 10 4 9 10-2 44-26 70-62 66-8-1-15-6-17-14z"
      fill="#43b04a"
      stroke="#14301a"
      strokeWidth="5"
      strokeLinejoin="round"
    />
    <path
      d="M24 84C42 62 58 44 84 24"
      fill="none"
      stroke="#14301a"
      strokeWidth="5"
      strokeLinecap="round"
    />
    <path
      d="M42 66l-12-2M52 54l-10-10M64 44l-2-14M60 56l14-2M48 74l8 10"
      fill="none"
      stroke="#14301a"
      strokeWidth="4"
      strokeLinecap="round"
    />
    <path
      d="M34 90c-8 12-6 22 6 24 12 2 20-4 22-14"
      fill="none"
      stroke="#14301a"
      strokeWidth="5"
      strokeLinecap="round"
    />
    <rect
      x="64"
      y="94"
      width="22"
      height="12"
      rx="3"
      transform="rotate(-35 75 100)"
      fill="#f2c94c"
      stroke="#14301a"
      strokeWidth="4"
    />
    <path d="M82 80l8-8M92 90l8-8" stroke="#14301a" strokeWidth="4" strokeLinecap="round" />
  </svg>
);

/** Green KPIs: carbon emissions of the period = energy x the site emission factor (Setup, Limits and targets). */
export function CarbonBody({ doc, period: preset, sources }: V2GadgetProps) {
  const period = useResolvedPeriod(doc, preset, 'this_year');
  const { siteId } = useActiveSite();
  const settings = useSiteSettings(siteId);
  const { query: devicesQ, devices } = useSourceDevices({
    deviceIds: sources.deviceIds,
  } as GadgetContext);
  const ids = useMemo(() => devices.map((d) => d.id), [devices]);
  const energy = useGadgetEnergy(
    ids,
    CARBON_TAG,
    { from: toSiteIso(period.current.from), to: toSiteIso(period.current.to) },
    period.grain,
  );
  const unalloc = unallocatedOfEnergy(energy.data, ids);
  const factor = settings.data?.emissionFactorKgPerKwh;
  const model = useMemo(
    () =>
      factor !== null && factor !== undefined && energy.data
        ? buildCarbon(period, ids, energy.data, factor)
        : null,
    [factor, energy.data, period, ids],
  );
  usePublishCsv(
    doc.id,
    preset,
    model
      ? {
          headers: ['Period', 'tCO2e'],
          rows: model.rows.map((r) => [r.label, r.t === null ? '' : +r.t.toFixed(3)]),
          filename: 'carbon-emissions',
        }
      : null,
  );

  const state = lifecycle([settings, devicesQ, ...(ids.length ? [energy] : [])]);
  if (state?.state === 'loading') return <SumState kind="loading" />;
  if (state?.state === 'error')
    return (
      <SumState
        kind="error"
        message={state.message}
        {...(state.retry ? { onRetry: state.retry } : {})}
      />
    );
  if (factor === null || factor === undefined)
    return (
      <SumState kind="empty" message="Emission factor not set">
        <Link to="/setup/settings">Open Limits and targets</Link>
      </SumState>
    );
  if (ids.length === 0) return <SumState kind="empty" message={NO_SOURCES} />;
  return (
    <div className="sum-kpi">
      <div className="sum-kpi-row">
        <div className="sum-kpi-icon">{LEAF}</div>
        <div className="sum-kpi-val">
          <span>{fmtNumber(model?.tonnes ?? null, 1)}</span> tCO₂e
        </div>
      </div>
      <div className="sum-kpi-cap">Carbon Emissions</div>
      <div className="sum-kpi-note">Grid factor {factor} kg/kWh</div>
      {unalloc > 0 && (
        <div className="sum-kpi-note">{unallocatedExcludedNote(unalloc, 'kWh', 'CO2')}</div>
      )}
    </div>
  );
}
