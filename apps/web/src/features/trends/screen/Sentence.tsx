/** The menus of the sentence "Show [quantity] for [place] over [period]", and of "+ Compare" and "More options". */
import { useState, type ReactNode } from 'react';
import { siteMidnight, siteParts } from '@qtech-ems/contracts';
import { addBlocked, MAX_LINES, type Plan } from './lines';
import { ForList, type HealthOf } from './ForList';
import type { Plant } from './plant';
import {
  AGO,
  EACH,
  PERIODS,
  QUANTITIES,
  SAME,
  type Ago,
  type Line,
  type Period,
  type View,
  type Window,
} from './view';

function Item({
  current,
  disabledReason,
  hint,
  onClick,
  children,
}: {
  current?: boolean;
  disabledReason?: string | null;
  hint?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="ts-mi"
      aria-current={current ? 'true' : undefined}
      disabled={!!disabledReason}
      title={disabledReason ?? undefined}
      onClick={onClick}
    >
      <span>{children}</span>
      {hint && <span className="ts-meta">{hint}</span>}
    </button>
  );
}

export function QuantityList({
  value,
  reported,
  onPick,
}: {
  value: string;
  /** Quantity ids the place reports. */
  reported: ReadonlySet<string>;
  onPick: (q: string) => void;
}) {
  return (
    <>
      {QUANTITIES.map((q) => (
        <Item
          key={q.id}
          current={q.id === value}
          disabledReason={reported.has(q.id) ? null : 'Not measured here'}
          hint={reported.has(q.id) ? q.hint : 'not measured here'}
          onClick={() => onPick(q.id)}
        >
          {q.label}
        </Item>
      ))}
      <p className="ts-hint">Phase-by-phase values and harmonics are under More options.</p>
    </>
  );
}

const two = (n: number) => String(n).padStart(2, '0');
const dateValue = (ms: number) => {
  const p = siteParts(ms);
  return `${p.y}-${two(p.m + 1)}-${two(p.d)}`;
};
/** The window of two picked site dates, both included; null for a reversed or over-long pick. */
export function pickedWindow(from: string, to: string): Window | null {
  const read = (v: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    return m ? siteMidnight(+m[1]!, +m[2]! - 1, +m[3]!) : null;
  };
  const a = read(from);
  const b = read(to);
  if (a === null || b === null) return null;
  const end = b + 86_400_000;
  return end > a && end - a <= 60 * 86_400_000 ? { from: a, to: end } : null;
}

export function PeriodList({
  view,
  todayText,
  onPick,
}: {
  view: View;
  todayText: string;
  onPick: (period: Period, win: Window | null) => void;
}) {
  const [dates, setDates] = useState(false);
  const [from, setFrom] = useState(() => dateValue(view.win?.from ?? Date.now() - 7 * 86_400_000));
  const [to, setTo] = useState(() => dateValue(view.win ? view.win.to - 1 : Date.now()));
  const win = pickedWindow(from, to);
  return (
    <>
      {PERIODS.map(([id, label]) => (
        <Item key={id} current={view.period === id} onClick={() => onPick(id, null)}>
          {id === 'today' ? todayText : label}
        </Item>
      ))}
      {view.period === 'window' && view.win && (
        <Item current onClick={() => onPick('window', view.win)}>
          {view.mark !== null || view.alarm ? 'Alarm window' : 'Custom window'}
        </Item>
      )}
      <button
        type="button"
        className="ts-mi"
        aria-expanded={dates}
        onClick={() => setDates((d) => !d)}
      >
        Pick dates…
      </button>
      {dates && (
        <form
          className="ts-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (win) onPick('window', win);
          }}
        >
          <label className="ts-fld">
            <span>From</span>
            <input
              type="date"
              className="ts-input"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label className="ts-fld">
            <span>To</span>
            <input
              type="date"
              className="ts-input"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          <button type="submit" className="ts-btn" disabled={!win}>
            Show these dates
          </button>
          {!win && <p className="ts-hint">Pick a first and last day, 60 days at most.</p>}
        </form>
      )}
    </>
  );
}

export function CompareList({
  view,
  plan,
  plant,
  healthOf,
  reported,
  onAdd,
  onAgo,
}: {
  view: View;
  plan: Plan;
  plant: Plant;
  healthOf: HealthOf;
  reported: ReadonlySet<string>;
  onAdd: (line: Line) => void;
  onAgo: (ago: Ago) => void;
}) {
  const [step, setStep] = useState<'kind' | 'meter' | 'quantity' | 'earlier'>('kind');
  const sameBlocked = addBlocked(plan, view.q);
  const full = plan.lines.length >= MAX_LINES ? sameBlocked : null;
  if (step === 'meter')
    return (
      <>
        <h3 className="ts-mh">Another meter or area, same quantity</h3>
        <ForList
          plant={plant}
          value={view.src}
          each={false}
          healthOf={healthOf}
          onPick={(src) => onAdd({ src, q: '' })}
        />
      </>
    );
  if (step === 'quantity') {
    const others = QUANTITIES.filter((q) => q.id !== view.q);
    const reasons = [
      ...new Set(others.flatMap((q) => (reported.has(q.id) ? (addBlocked(plan, q.id) ?? []) : []))),
    ];
    return (
      <>
        <h3 className="ts-mh">Another quantity, same place</h3>
        {others.map((q) => {
          const why = reported.has(q.id) ? addBlocked(plan, q.id) : 'Not measured here';
          return (
            <Item
              key={q.id}
              disabledReason={why}
              hint={why ? (reported.has(q.id) ? 'no room' : 'not measured here') : q.hint}
              onClick={() => onAdd({ src: SAME, q: q.id })}
            >
              {q.label}
            </Item>
          );
        })}
        {reasons.map((why) => (
          <p key={why} className="ts-hint">
            {why}
          </p>
        ))}
      </>
    );
  }
  if (step === 'earlier')
    return (
      <>
        <h3 className="ts-mh">Same thing, an earlier period</h3>
        {(Object.keys(AGO) as Ago[]).map((a) => (
          <Item
            key={a}
            disabledReason={view.ago.includes(a) ? 'Already on the chart' : full}
            onClick={() => onAgo(a)}
          >
            {AGO[a].label[0]!.toUpperCase() + AGO[a].label.slice(1)}
          </Item>
        ))}
        {full && <p className="ts-hint">{full}</p>}
      </>
    );
  return (
    <>
      <h3 className="ts-mh">Add a line to compare</h3>
      <Item disabledReason={sameBlocked} onClick={() => setStep('meter')}>
        + Another meter or area, same quantity
      </Item>
      <Item disabledReason={full} hint="e.g. Power factor" onClick={() => setStep('quantity')}>
        + Another quantity, same place
      </Item>
      <Item
        disabledReason={view.src === EACH ? 'Pick a meter or the whole site first' : full}
        hint="yesterday, last week"
        onClick={() => setStep('earlier')}
      >
        + Same thing, an earlier period
      </Item>
      <p className="ts-hint">
        {sameBlocked ??
          'Up to 8 lines. A second unit gets its own scale on the right; a third unit is not offered.'}
      </p>
    </>
  );
}

const OPTIONS: ReadonlyArray<readonly ['phases' | 'thd' | 'reactive' | 'band', string]> = [
  ['phases', 'Each phase separately (A, B, C)'],
  ['thd', 'Harmonics (THD) and unbalance'],
  ['reactive', 'Reactive and apparent power (kVAR, kVA)'],
  ['band', 'Lowest and highest band'],
];

export function OptionList({
  view,
  grain,
  threeWire,
  onChange,
}: {
  view: View;
  /** Set for energy: hour or day bars. */
  grain: 'hour' | 'day' | null;
  /** Name of the shown place when it is wired 3-wire. */
  threeWire: string | null;
  onChange: (patch: Partial<View>) => void;
}) {
  return (
    <>
      <h3 className="ts-mh">Show</h3>
      {grain ? (
        <fieldset className="ts-fieldset">
          <legend className="sr-only">Energy bars</legend>
          {(['hour', 'day'] as const).map((g) => (
            <label key={g} className="ts-mi">
              <input
                type="radio"
                name="ts-grain"
                checked={grain === g}
                onChange={() => onChange({ grain: g })}
              />
              <span>One bar per {g}</span>
            </label>
          ))}
        </fieldset>
      ) : (
        <>
          {OPTIONS.map(([key, label]) => (
            <label key={key} className="ts-mi">
              <input
                type="checkbox"
                checked={view[key]}
                onChange={(e) => onChange({ [key]: e.target.checked })}
              />
              <span>{label}</span>
            </label>
          ))}
          <label className="ts-mi">
            <input
              type="checkbox"
              checked={!view.oneAxis}
              onChange={(e) => onChange({ oneAxis: !e.target.checked })}
            />
            <span>Second scale on the right when units differ</span>
          </label>
        </>
      )}
      <p className="ts-hint">
        Up to 8 lines and 2 units on one chart; kW, kVAR and kVA share one scale.
        {threeWire &&
          ` ${threeWire} is wired 3-wire, so its line-to-neutral voltage and per-phase kW are not offered.`}
      </p>
    </>
  );
}
