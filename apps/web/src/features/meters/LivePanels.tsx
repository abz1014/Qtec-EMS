import type { ReactNode } from 'react';
import { Card, MetricTile } from '@/shared/ui';
import {
  fmtAmps,
  fmtHz,
  fmtKva,
  fmtKvar,
  fmtKw,
  fmtNumber,
  fmtPf,
  fmtVolts,
  type Formatted,
} from '@/shared/lib/format';
import { isDisplayable } from '@/shared/lib/quality';
import { PhaseBars } from './PhaseBars';
import { counterToK, phaseBalance, usable, type Reading, type Readings } from './model';

function PanelTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-4 flex items-center justify-between gap-3">
      <h2 className="font-display text-base font-semibold">{children}</h2>
      {aside}
    </div>
  );
}

interface TileProps {
  label: string;
  r: Reading | undefined;
  format: (v: number | null) => Formatted;
  offline: boolean;
  size?: 'sm' | 'md' | 'lg';
  value?: number | null;
}

function Tile({ label, r, format, offline, size = 'sm', value }: TileProps) {
  return (
    <MetricTile
      label={label}
      value={value === undefined ? usable(r) : value}
      quality={r?.quality ?? 2}
      format={format}
      size={size}
      unavailableReason={offline ? 'Meter offline' : r ? undefined : 'Not reported'}
    />
  );
}

const phases = (keys: [string, string, string], r: Readings) =>
  phaseBalance(keys.map((k, i) => ({ key: k, label: `L${i + 1}`, reading: r[k] })));

export function PowerPanel({ r, offline }: { r: Readings; offline: boolean }) {
  const lead = r['pf_total_lead'];
  const leadFlag = lead && isDisplayable(lead.quality, lead.value) ? lead.value !== 0 : null;
  const bal = phases(['p_a', 'p_b', 'p_c'], r);
  return (
    <Card className="p-5 xl:col-span-2" aria-labelledby="power-h">
      <PanelTitle>
        <span id="power-h">Power</span>
      </PanelTitle>
      <div className="grid gap-6 md:grid-cols-[minmax(0,15rem)_1fr]">
        <Tile label="Active power" r={r['p_total']} format={fmtKw} offline={offline} size="lg" />
        <PhaseBars
          label="Active power per phase"
          balance={bal}
          format={fmtKw}
          thresholds={[10, 20]}
          offline={offline}
        />
      </div>
      <div className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4 border-t border-line/30 pt-4 sm:grid-cols-5">
        <Tile label="Reactive" r={r['q_total']} format={fmtKvar} offline={offline} />
        <Tile label="Apparent" r={r['s_total']} format={fmtKva} offline={offline} />
        <Tile
          label="Power factor"
          r={r['pf_total']}
          format={(v) => fmtPf(v, leadFlag)}
          offline={offline}
        />
        <Tile label="Demand now" r={r['p_dmd_present']} format={fmtKw} offline={offline} />
        <Tile label="Demand peak" r={r['p_dmd_peak']} format={fmtKw} offline={offline} />
      </div>
    </Card>
  );
}

/** Frequency with a small gauge: 49.5 to 50.5 Hz, nominal 50 Hz in the middle. */
export function FrequencyPanel({ r, offline }: { r: Readings; offline: boolean }) {
  const hz = offline ? null : usable(r['freq']);
  const pos = hz === null ? null : Math.min(100, Math.max(0, ((hz - 49.5) / 1) * 100));
  return (
    <Card className="p-5" aria-labelledby="freq-h">
      <PanelTitle>
        <span id="freq-h">Frequency</span>
      </PanelTitle>
      <Tile label="Grid frequency" r={r['freq']} format={fmtHz} offline={offline} size="lg" />
      <div className="mt-6" aria-hidden="true">
        <div className="relative h-2 rounded-full bg-raised/70">
          <div className="absolute inset-y-0 left-[30%] right-[30%] rounded-full bg-good/25" />
          <div className="absolute -top-1 bottom-[-4px] left-1/2 w-px bg-ink/50" />
          {pos !== null && (
            <div
              className="absolute top-1/2 h-4 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-live shadow-[0_0_12px_rgb(var(--live))] transition-[left] duration-500"
              style={{ left: `${pos}%` }}
            />
          )}
        </div>
        <div className="mt-1.5 flex justify-between text-[11px] text-faint">
          <span>49.5</span>
          <span>50 Hz</span>
          <span>50.5</span>
        </div>
      </div>
      <p className="mt-3 text-xs text-dim">
        {hz === null
          ? 'No usable frequency reading.'
          : Math.abs(hz - 50) <= 0.2
            ? 'Within the normal band of 50 Hz ± 0.2.'
            : `Outside the normal band: ${fmtNumber(hz - 50, 2)} Hz from nominal.`}
      </p>
    </Card>
  );
}

export function VoltagePanel({ r, offline }: { r: Readings; offline: boolean }) {
  return (
    <Card className="p-5" aria-labelledby="volt-h">
      <PanelTitle>
        <span id="volt-h">Voltage</span>
      </PanelTitle>
      <h3 className="label mb-2">Line to neutral</h3>
      <PhaseBars
        label="Line-to-neutral voltage per phase"
        balance={phases(['v_an', 'v_bn', 'v_cn'], r)}
        format={fmtVolts}
        thresholds={[2, 3]}
        offline={offline}
      />
      <div className="mt-3">
        <Tile label="L-N average" r={r['v_ln_avg']} format={fmtVolts} offline={offline} />
      </div>
      <h3 className="label mb-2 mt-5 border-t border-line/30 pt-4">Line to line</h3>
      <PhaseBars
        label="Line-to-line voltage per pair"
        balance={phaseBalance(
          (
            [
              ['v_ab', 'L1-L2'],
              ['v_bc', 'L2-L3'],
              ['v_ca', 'L3-L1'],
            ] as const
          ).map(([k, label]) => ({ key: k, label, reading: r[k] })),
        )}
        format={fmtVolts}
        thresholds={[2, 3]}
        offline={offline}
      />
      <div className="mt-3">
        <Tile label="L-L average" r={r['v_ll_avg']} format={fmtVolts} offline={offline} />
      </div>
    </Card>
  );
}

export function CurrentPanel({ r, offline }: { r: Readings; offline: boolean }) {
  return (
    <Card className="p-5" aria-labelledby="amp-h">
      <PanelTitle>
        <span id="amp-h">Current</span>
      </PanelTitle>
      <PhaseBars
        label="Current per phase"
        balance={phases(['i_a', 'i_b', 'i_c'], r)}
        format={fmtAmps}
        thresholds={[10, 20]}
        offline={offline}
      />
      <div className="mt-5 grid grid-cols-2 gap-4 border-t border-line/30 pt-4">
        <Tile label="Average" r={r['i_avg']} format={fmtAmps} offline={offline} size="md" />
        <Tile label="Neutral" r={r['i_n']} format={fmtAmps} offline={offline} size="md" />
      </div>
    </Card>
  );
}

const fmtEnergy = (unit: string) => (v: number | null) => ({
  text: fmtNumber(v, 1),
  unit,
});

const COUNTERS = [
  ['e_act_del', 'Active, delivered', 'kWh'],
  ['e_act_rec', 'Active, received', 'kWh'],
  ['e_react_del', 'Reactive, delivered', 'kVARh'],
  ['e_react_rec', 'Reactive, received', 'kVARh'],
] as const;

export function EnergyPanel({ r, offline }: { r: Readings; offline: boolean }) {
  return (
    <Card className="p-5" aria-labelledby="energy-h">
      <PanelTitle>
        <span id="energy-h">Energy counters</span>
      </PanelTitle>
      <div className="grid grid-cols-2 gap-5 lg:grid-cols-4">
        {COUNTERS.map(([key, label, unit]) => (
          <Tile
            key={key}
            label={label}
            r={r[key]}
            value={counterToK(r[key])}
            format={fmtEnergy(unit)}
            offline={offline}
            size="md"
          />
        ))}
      </div>
      <p className="mt-4 text-xs text-faint">
        Lifetime totals since the meter was commissioned. For energy over a period, see the Energy
        page.
      </p>
    </Card>
  );
}
