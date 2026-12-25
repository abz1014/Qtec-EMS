import { z } from 'zod';
import { toSiteIso } from '@qtech-ems/contracts';
import { QualityValue } from '@/design';
import { useOverview } from '@/shared/api/queries';
import { fmtNumber } from '@/shared/lib/format';
import { meterStateOf } from '@/shared/live/meterState';
import {
  NO_SOURCES,
  lifecycle,
  sourceUnits,
  useGadgetEnergy,
  useSourceDevices,
  readAt,
} from './data';
import { alignEnergy, energyUnit, totalOf } from './model';
import { defineGadget, type GadgetContext, type GadgetResult } from './types';

const optionsSchema = z.object({ maxRows: z.number().int().min(1).max(50).default(10) });
type Options = z.infer<typeof optionsSchema>;

export interface RankingRow {
  id: string;
  name: string;
  /** kWh over the period; null when there is nothing to show. */
  value: number | null;
  /** measured: the meter reports this tag at all. Not measured is not the same as no data. */
  status: 'ok' | 'no_data' | 'not_measured';
  /** Bar length 0..1 relative to the largest value. */
  share: number;
  /** "total meter", "sum of 3 meters"; null for a single device. */
  note?: string | null;
}

export interface RankingData {
  rows: RankingRow[];
  unit: string;
  total: number | null;
  hiddenRows: number;
}

/**
 * Pure: rank sources by energy, highest first; no-data then not-measured rows sink to the bottom. A source
 * with several devices adds them up; it is not-measured when none of them measures the tag, and no-data
 * when one that does has nothing (a partial sum would read as a real, lower number).
 */
export function buildRanking(
  devices: Array<{ id: string; name: string; deviceIds?: string[]; note?: string | null }>,
  energy: Parameters<typeof alignEnergy>[0],
  buckets: number[],
  measurement: string,
  maxRows: number,
  /** Meters that never reported (shared meter state): they measure nothing, whatever the energy query says. */
  neverConnected: ReadonlySet<string> = new Set(),
): RankingData {
  const rows: RankingRow[] = devices.map((d) => {
    const note = d.note ?? null;
    const parts = (d.deviceIds ?? [d.id])
      .filter((id) => !neverConnected.has(id))
      .map((id) => alignEnergy(energy, id, buckets));
    const measured = parts.flatMap((a) => (a.measured ? [totalOf(a.values)] : []));
    if (measured.length === 0)
      return { id: d.id, name: d.name, value: null, status: 'not_measured', share: 0, note };
    const value = measured.some((v) => v === null)
      ? null
      : measured.reduce<number>((a, b) => a + (b as number), 0);
    return {
      id: d.id,
      name: d.name,
      value,
      status: value === null ? 'no_data' : 'ok',
      share: 0,
      note,
    };
  });
  const order = { ok: 0, no_data: 1, not_measured: 2 } as const;
  rows.sort(
    (a, b) =>
      order[a.status] - order[b.status] ||
      (b.value ?? 0) - (a.value ?? 0) ||
      a.name.localeCompare(b.name),
  );
  const max = Math.max(0, ...rows.map((r) => r.value ?? 0));
  for (const r of rows) r.share = max > 0 && r.value !== null ? r.value / max : 0;
  const shown = rows.slice(0, maxRows);
  return {
    rows: shown,
    unit: energyUnit(measurement),
    total: totalOf(rows.map((r) => r.value)),
    hiddenRows: rows.length - shown.length,
  };
}

function useRanking(ctx: GadgetContext<Options>): GadgetResult<RankingData> {
  const { query, devices } = useSourceDevices(ctx);
  const overview = useOverview();
  const units = sourceUnits(ctx, devices);
  const ids = devices.map((d) => d.id);
  const { period } = ctx;
  const energy = useGadgetEnergy(
    ids,
    ctx.measurement,
    { from: toSiteIso(period.current.from), to: toSiteIso(period.current.to) },
    period.grain,
  );
  if (query.isSuccess && ids.length === 0) return { state: 'empty', reason: NO_SOURCES };
  // the shared state only refines the ranking: if it fails, rank from the energy alone
  const state = lifecycle([query, energy, ...(overview.isError ? [] : [overview])]);
  if (state) return state;
  const data = buildRanking(
    units,
    energy.data,
    period.buckets,
    ctx.measurement,
    ctx.options.maxRows,
    new Set(
      (overview.data?.devices ?? [])
        .filter((o) => meterStateOf(o.online, o.last_seen).kind === 'never')
        .map((o) => o.id),
    ),
  );
  if (data.rows.every((r) => r.status !== 'ok'))
    return {
      state: 'empty',
      reason: 'No device has readings for this measurement in this period.',
    };
  return { state: 'ready', data, updatedAt: readAt(energy) };
}

const REASON = { no_data: 'No data in this period', not_measured: 'Not measured by this meter' };

function View({ data }: { data: RankingData; ctx: GadgetContext<Options> }) {
  return (
    <div>
      <ol className="gx-rank">
        {data.rows.map((r) => (
          <li key={r.id} data-status={r.status}>
            <span className="gx-rank-n">
              <span className="gx-rank-name">{r.name}</span>
              {r.note && <span className="gx-note-inline">{r.note}</span>}
            </span>
            {r.status === 'ok' ? (
              <span
                className="gx-rank-bar"
                role="presentation"
                style={{ ['--w' as string]: `${Math.max(2, r.share * 100)}%` }}
              />
            ) : (
              <span className="gx-rank-bar q-nd-hatch" role="img" aria-label={REASON[r.status]} />
            )}
            <span className="gx-rank-v">
              {r.status === 'ok' ? (
                <QualityValue
                  value={r.value}
                  quality={0}
                  format={(v) => fmtNumber(v, 0)}
                  unit={data.unit}
                />
              ) : (
                <QualityValue value={null} quality={r.status === 'no_data' ? 2 : 4} />
              )}
            </span>
          </li>
        ))}
      </ol>
      {data.hiddenRows > 0 && <p className="gx-note">+{data.hiddenRows} more not shown</p>}
    </div>
  );
}

export const rankingGadget = defineGadget<RankingData, Options>({
  type: 'ranking',
  allMeters: true,
  label: 'Ranking',
  description:
    'Devices ranked by energy over the period. Meters that do not measure it are marked.',
  defaultSpan: 4,
  defaultPeriod: 'last_7d',
  defaultMeasurement: 'e_act_del',
  defaultOptions: { maxRows: 10 },
  optionsSchema,
  editFields: [{ key: 'maxRows', label: 'Rows shown', kind: 'number' }],
  useData: useRanking,
  View,
  unit: (ctx) => energyUnit(ctx.measurement),
  toCsv: (d) => ({
    header: ['Rank', 'Device', `Energy (${d.unit})`, 'Status'],
    rows: d.rows.map((r, i) => [
      r.status === 'ok' ? i + 1 : null,
      r.name,
      r.value,
      r.status === 'ok' ? 'ok' : r.status === 'no_data' ? 'no data' : 'not measured',
    ]),
  }),
});
