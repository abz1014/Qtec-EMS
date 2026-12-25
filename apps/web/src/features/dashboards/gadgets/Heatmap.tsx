import { z } from 'zod';
import { isLongRange, openPeriodEnd } from '@/shared/api/queries';
import { toSiteIso } from '@qtech-ems/contracts';
import { EChart, buildHeatmapOption, useChartPalette, useReducedMotion } from '@/design/charts';
import { NO_SOURCES, lifecycle, useGadgetEnergy, useSourceDevices, readAt } from './data';
import { alignEnergy, dayLabel, energyUnit, heatCells, sumBuckets } from './model';
import { defineGadget, type GadgetContext, type GadgetResult } from './types';

const optionsSchema = z.object({});
type Options = z.infer<typeof optionsSchema>;

export interface HeatmapData {
  hours: string[];
  days: string[];
  /** [hour index, day index, kWh | null]; null cells are drawn empty, never as zero. */
  cells: Array<[number, number, number | null]>;
  unit: string;
}

const HOURS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'));
const HOUR_MS = 3_600_000;

/** Pure: hourly energy summed over the devices, laid out as hour of day by calendar day. */
export function buildHeatmap(
  ids: string[],
  energy: Parameters<typeof alignEnergy>[0],
  from: number,
  to: number,
  measurement: string,
): HeatmapData {
  const buckets: number[] = [];
  for (let t = from; t < to; t += HOUR_MS) buckets.push(t);
  const values = sumBuckets(
    ids.map((id) => alignEnergy(energy, id, buckets)),
    buckets.length,
  );
  const { cells, days } = heatCells(buckets, values, from);
  return { hours: HOURS, days: days.map(dayLabel), cells, unit: energyUnit(measurement) };
}

function useHeatmap(ctx: GadgetContext<Options>): GadgetResult<HeatmapData> {
  const { query, devices } = useSourceDevices(ctx);
  const ids = devices.map((d) => d.id);
  const { period } = ctx;
  const from = period.current.from;
  const to = openPeriodEnd(from, period.current.to, period.now);
  const energy = useGadgetEnergy(
    ids,
    ctx.measurement,
    { from: toSiteIso(from), to: toSiteIso(to) },
    'hour',
    { long: isLongRange(from, period.current.to) },
  );
  if (query.isSuccess && ids.length === 0) return { state: 'empty', reason: NO_SOURCES };
  const state = lifecycle([query, energy]);
  if (state) return state;
  const data = buildHeatmap(ids, energy.data, from, to, ctx.measurement);
  if (data.cells.every((c) => c[2] === null))
    return { state: 'empty', reason: 'No hourly energy readings in this period.' };
  return { state: 'ready', data, updatedAt: readAt(energy) };
}

function View({ data, ctx }: { data: HeatmapData; ctx: GadgetContext<Options> }) {
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  // y axis: oldest day at the top
  const option = buildHeatmapOption({
    xLabels: data.hours,
    yLabels: data.days,
    cells: data.cells,
    palette,
    reducedMotion: reduced,
    unit: data.unit,
  });
  (option.yAxis as { inverse?: boolean }).inverse = true;
  return (
    <EChart
      option={option}
      height={ctx.size === 'large' ? 520 : Math.max(220, 60 + data.days.length * 26)}
    />
  );
}

export const heatmapGadget = defineGadget<HeatmapData, Options>({
  type: 'heatmap',
  label: 'Hour by day heat map',
  description: 'Hourly energy by hour of day and calendar day, to spot daily patterns.',
  defaultSpan: 6,
  defaultPeriod: 'last_7d',
  defaultMeasurement: 'e_act_del',
  defaultOptions: {},
  optionsSchema,
  editFields: [],
  useData: useHeatmap,
  View,
  unit: (ctx) => energyUnit(ctx.measurement),
  toCsv: (d) => ({
    header: ['Day', 'Hour', `Energy (${d.unit})`],
    rows: d.cells.map(([h, di, v]) => [d.days[di], `${d.hours[h]}:00`, v]),
  }),
});
