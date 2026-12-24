import { useMemo } from 'react';
import { GadgetCard } from '@/design/gadget';
import { toDateInput } from '@/features/energy/model';
import { usePeriodCut } from '@/shared/api/queries';
import type { EnergyGrain } from '@/shared/api/types';
import { useHierarchy } from '@/shared/hierarchy';
import { useActiveSite } from '@/shared/site';
import { SourceTree } from './SourceTree';
import {
  REPORT_PRESET_OPTIONS,
  clampToToday,
  rangeText,
  reportRange,
  type ReportPresetId,
} from './periods';
import type { ReportTemplate } from './templates';

export interface FormState {
  sel: string[];
  preset: ReportPresetId;
  from: string;
  to: string;
  rollup: EnergyGrain;
}

const ROLLUPS: { value: EnergyGrain; label: string }[] = [
  { value: 'hour', label: 'Hour' },
  { value: 'day', label: 'Day' },
  { value: 'month', label: 'Month' },
];

export const initialForm = (now: number): FormState => ({
  sel: [],
  preset: 'last_30d',
  from: toDateInput(now - 29 * 86_400_000),
  to: toDateInput(now),
  rollup: 'day',
});

/** The parameter card of a report template (mockup `showParams`). */
export function ParamsForm({
  tpl,
  form,
  onChange,
  onGenerate,
  onSave,
  saveReason,
  message,
  now,
}: {
  tpl: ReportTemplate;
  form: FormState;
  onChange: (f: FormState) => void;
  onGenerate: () => void;
  onSave: () => void;
  /** Why Save is unavailable (null = available). */
  saveReason: string | null;
  message?: string | null;
  now: number;
}) {
  const { siteId, site } = useActiveSite();
  const hier = useHierarchy(siteId);
  const idx = hier.index;
  const cut = usePeriodCut();
  const range = useMemo(
    () => reportRange(form.preset, now, { from: form.from, to: form.to }, cut, tpl.id),
    [form.preset, form.from, form.to, now, cut, tpl.id],
  );
  const total = idx?.root
    ? (idx.children.get(idx.root.id) ?? []).find((n) => n.isTotal)
    : undefined;
  const srcText =
    form.sel.length === 0
      ? `Site total (${total?.name ?? site?.name ?? 'site meter'})`
      : form.sel.map((id) => idx?.byId.get(id)?.name ?? id).join(', ');
  const rangeLine = range
    ? `Range: ${(() => {
        const c = clampToToday(range, now);
        return rangeText(c.from, c.to);
      })()} (Pakistan Time)`
    : 'Range: the end date is before the start date';
  const set = (p: Partial<FormState>) => onChange({ ...form, ...p });
  const custom = form.preset === 'custom';
  const shownFrom = custom ? form.from : range ? toDateInput(range.from) : form.from;
  const shownTo = custom
    ? form.to
    : range
      ? toDateInput(clampToToday(range, now).to - 86_400_000)
      : form.to;
  const maxDate = toDateInput(now);

  return (
    <div className="rep-card">
      <GadgetCard
        title={`${tpl.title} Report`}
        subtitle={tpl.desc}
        subtitleTz={false}
        badge={tpl.preview ? 'Preview' : undefined}
      >
        {() => (
          <div className="rep-form">
            <section className="rep-sec">
              <h3 className="rep-h3">Sources</h3>
              <div className="rep-srcsum">Selected: {srcText}</div>
              {idx ? (
                <SourceTree
                  idx={idx}
                  retired={hier.data?.retired.map((r) => ({ id: r.id, name: r.name }))}
                  selected={form.sel}
                  onChange={(sel) => set({ sel })}
                />
              ) : (
                <div
                  className="rep-tree"
                  role="group"
                  aria-label="Meter selection"
                  aria-busy="true"
                />
              )}
              <div className="rep-hint">
                Leave empty for the site total ({total?.name ?? 'site meter'}). A selected group
                includes its meters, which are never added twice.
              </div>
            </section>
            <section className="rep-sec">
              <h3 className="rep-h3">Period</h3>
              <label className="rep-lbl">
                Preset
                <select
                  className="rep-input"
                  aria-label="Period preset"
                  value={form.preset}
                  onChange={(e) => set({ preset: e.target.value as ReportPresetId })}
                >
                  {REPORT_PRESET_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="rep-dates">
                <label className="rep-lbl">
                  From
                  <input
                    className="rep-input"
                    type="date"
                    aria-label="From date"
                    max={maxDate}
                    value={shownFrom}
                    disabled={!custom}
                    onChange={(e) => set({ from: e.target.value || form.from })}
                  />
                </label>
                <label className="rep-lbl">
                  To
                  <input
                    className="rep-input"
                    type="date"
                    aria-label="To date"
                    max={maxDate}
                    value={shownTo}
                    disabled={!custom}
                    onChange={(e) => set({ to: e.target.value || form.to })}
                  />
                </label>
              </div>
              <div className="rep-rng">{rangeLine}</div>
              <h3 className="rep-h3">Rollup</h3>
              <div className="rep-seg" role="radiogroup" aria-label="Rollup">
                {ROLLUPS.map((g) => (
                  <button
                    key={g.value}
                    type="button"
                    role="radio"
                    className={form.rollup === g.value ? 'on' : ''}
                    aria-checked={form.rollup === g.value}
                    onClick={() => set({ rollup: g.value })}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
              <div className="rep-actions">
                <button
                  type="button"
                  className="rep-primary"
                  disabled={!range}
                  title={range ? undefined : 'The end date must not be before the start date'}
                  onClick={onGenerate}
                >
                  Generate report
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={!range || saveReason !== null}
                  title={saveReason ?? undefined}
                  onClick={onSave}
                >
                  Save
                </button>
                {message && (
                  <span className="rep-msg" role="status">
                    {message}
                  </span>
                )}
              </div>
            </section>
          </div>
        )}
      </GadgetCard>
    </div>
  );
}
