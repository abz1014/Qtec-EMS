import { useMemo } from 'react';
import { EChart, cssColor } from '@/shared/ui';
import { fmtEnergy, flagNotes, type EnergyModel, type MeterInfo, type MetricInfo } from './model';
import { hatch, meterColor } from './colors';

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

const WARN_PATH = 'path://M12 2 L23 21 L1 21 Z';

export function EnergyChart({
  model,
  meters,
  unit,
  theme,
  height = 380,
}: {
  model: EnergyModel;
  meters: MeterInfo[];
  unit: MetricInfo['unit'];
  theme: string;
  height?: number;
}) {
  const option = useMemo(() => {
    const ink = cssColor('ink');
    const dim = cssColor('dim');
    const lineC = cssColor('line', 0.35);
    const warn = cssColor('warn');
    const rows = model.rows;

    const series: unknown[] = meters.map((m, i) => {
      const solid = meterColor(i);
      return {
        name: m.name,
        type: 'bar',
        stack: 'energy',
        barMaxWidth: 46,
        emphasis: { focus: 'series' },
        itemStyle: { color: solid, borderRadius: 0 },
        data: rows.map((r) => {
          const c = r.cells[m.id]!;
          if (c.value === null) return { value: null };
          return c.partial
            ? {
                value: c.value,
                itemStyle: {
                  color: hatch(solid, meterColor(i, 0.28)),
                  borderColor: solid,
                  borderWidth: 1,
                  borderType: 'dashed',
                },
              }
            : c.value;
        }),
      };
    });

    // Warning markers above buckets that carry a gap or reset flag.
    series.push({
      name: 'Gap or reset',
      type: 'scatter',
      symbol: WARN_PATH,
      symbolSize: 13,
      symbolOffset: [0, -13],
      z: 10,
      silent: true,
      itemStyle: { color: warn },
      tooltip: { show: false },
      data: rows.map((r) => (r.gap || r.reset ? [r.label, r.total ?? 0] : null)),
    });

    return {
      animationDuration: 500,
      grid: { left: 8, right: 12, top: 28, bottom: rows.length > 72 ? 52 : 8, containLabel: true },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow', shadowStyle: { color: cssColor('ink', 0.05) } },
        backgroundColor: cssColor('raised', 0.97),
        borderColor: cssColor('line', 0.6),
        extraCssText: 'max-width:340px;white-space:normal;',
        textStyle: { color: ink },
        formatter: (params: { dataIndex: number }[]) => {
          const r = rows[params[0]?.dataIndex ?? -1];
          if (!r) return '';
          const lines = meters.map((m, i) => {
            const c = r.cells[m.id]!;
            const v =
              c.value === null
                ? '—'
                : (() => {
                    const f = fmtEnergy(c.value, unit);
                    return `${f.text} ${f.unit}`;
                  })();
            const tag =
              c.partial && c.value !== null
                ? ' <i style="opacity:.7">partial</i>'
                : c.value === null
                  ? ' <i style="opacity:.7">no data</i>'
                  : '';
            return `<div style="display:flex;gap:10px;justify-content:space-between"><span><span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${meterColor(i)};margin-right:6px"></span>${esc(m.name)}</span><b>${v}${tag}</b></div>`;
          });
          const t = fmtEnergy(r.total, unit);
          const notes = meters.flatMap((m) => {
            const c = r.cells[m.id]!;
            return c.value === null ? [] : flagNotes(c).map((n) => `${esc(m.name)}: ${esc(n)}`);
          });
          return `<div style="min-width:220px"><div style="font-weight:600;margin-bottom:4px">${esc(r.longLabel)}</div>${lines.join('')}<div style="display:flex;justify-content:space-between;margin-top:5px;padding-top:5px;border-top:1px solid ${lineC}"><span>Total</span><b>${t.text} ${t.unit}</b></div>${notes.length ? `<div style="margin-top:6px;color:${warn};font-size:11px;line-height:1.4">${notes.map((n) => `&#9650; ${n}`).join('<br/>')}</div>` : ''}</div>`;
        },
      },
      xAxis: {
        type: 'category',
        data: rows.map((r) => r.label),
        axisLine: { lineStyle: { color: lineC } },
        axisTick: { show: false },
        axisLabel: { color: dim, fontSize: 11, hideOverlap: true },
      },
      yAxis: {
        type: 'value',
        name: unit,
        nameTextStyle: { color: dim, align: 'left' },
        axisLabel: { color: dim, fontSize: 11 },
        splitLine: { lineStyle: { color: lineC, type: 'dashed' } },
      },
      dataZoom:
        rows.length > 72
          ? [
              { type: 'inside' },
              { type: 'slider', height: 18, bottom: 6, borderColor: 'transparent' },
            ]
          : [],
      series,
    };
    // theme is a dependency so colours re-resolve after toggling
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, meters, unit, theme]);

  return <EChart option={option} height={height} />;
}

export function EnergyDonut({
  model,
  meters,
  unit,
  theme,
}: {
  model: EnergyModel;
  meters: MeterInfo[];
  unit: MetricInfo['unit'];
  theme: string;
}) {
  const option = useMemo(() => {
    const ink = cssColor('ink');
    const t = fmtEnergy(model.total, unit);
    return {
      animationDuration: 500,
      tooltip: {
        trigger: 'item',
        backgroundColor: cssColor('raised', 0.97),
        borderColor: cssColor('line', 0.6),
        textStyle: { color: ink },
        formatter: (p: { name: string; value: number; percent: number }) => {
          const f = fmtEnergy(p.value, unit);
          return `${esc(p.name)}<br/><b>${f.text} ${f.unit}</b> (${p.percent.toFixed(1)}%)`;
        },
      },
      title: {
        text: model.total === null ? '—' : t.text,
        subtext: t.unit,
        left: 'center',
        top: '38%',
        textStyle: {
          color: ink,
          fontSize: 22,
          fontWeight: 600,
          fontFamily: 'Bricolage Grotesque Variable, system-ui',
        },
        subtextStyle: { color: cssColor('dim'), fontSize: 12 },
      },
      series: [
        {
          type: 'pie',
          radius: ['62%', '86%'],
          avoidLabelOverlap: true,
          label: { show: false },
          itemStyle: { borderColor: cssColor('surface'), borderWidth: 3, borderRadius: 4 },
          data: meters
            .map((m, i) => ({ m, i }))
            .filter(({ m }) => (model.meters.find((x) => x.id === m.id)?.total ?? 0) > 0)
            .map(({ m, i }) => ({
              name: m.name,
              value: model.meters.find((x) => x.id === m.id)!.total!,
              itemStyle: { color: meterColor(i) },
            })),
        },
      ],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, meters, unit, theme]);
  return <EChart option={option} height={230} />;
}
