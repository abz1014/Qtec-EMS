import {
  DEFAULT_CALENDAR_RULE,
  ReportModelSchema,
  resolvePeriod,
  type EnergyBucket,
  type NodeEnergy,
  type PeriodCut,
} from '@qtech-ems/contracts';
import { ReportError } from '../report.model';
import { energyUsageTemplate } from './energy-usage';
import { co2Template } from './co2';
import { alarmSummaryTemplate } from './alarm-summary';
import { dataHealthTemplate } from './data-health';
import { DEMAND_MONTH_NOTE, demandMdiTemplate } from './demand-mdi';
import { powerFactorTemplate } from './power-factor';
import { energyReadGrain, reportWindow, reportWindowFor, shapeEnergy } from './report-scope';
import {
  DAY1,
  NOW,
  fakePorts,
  nodeEnergyOf,
  params,
  siteHierarchy,
  siteIso,
} from './template.fixtures';

/** F-1c: reports on the production day (06:00 to 06:00). */
const CUT: PeriodCut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
const HOUR = 3_600_000;
const T = (s: string) => Date.parse(s);
const signal = new AbortController().signal;

function hourBucket(ts: number, wh: number): EnergyBucket {
  return {
    ts: new Date(ts).toISOString(),
    energy: String(wh),
    nOk: 60,
    nGap: 0,
    nReset: 0,
    minutes: 60,
    expectedMinutes: 60,
    complete: true,
  };
}

/** The site total meter, 10 kWh in every hour from 1 Dec 06:00, for `hours` hours; node totals as the service plans them. */
function hourlyTotal(hours: number): NodeEnergy {
  const start = T('2026-12-01T06:00:00+05:00');
  const base = nodeEnergyOf(siteHierarchy(), { D_TOT: [hours * 10_000] }, { days: 1 });
  return {
    ...base,
    grain: 'hour',
    devices: base.devices.map((d) => ({
      ...d,
      series: Array.from({ length: hours }, (_v, i) => hourBucket(start + i * HOUR, 10_000)),
    })),
  };
}

function portsWith(answer: NodeEnergy, cut: PeriodCut | undefined = CUT) {
  const base = fakePorts({ activeAnswer: answer, hourlyAnswer: answer, now: NOW });
  const asked: string[] = [];
  return {
    asked,
    ports: {
      ...base,
      ...(cut ? { productionCut: () => Promise.resolve(cut) } : {}),
      nodeEnergy: (q: Parameters<typeof base.nodeEnergy>[0], s: AbortSignal) => {
        asked.push(q.grain);
        return base.nodeEnergy(q, s);
      },
    },
  };
}

describe('the report window on the production day (F-1c)', () => {
  it('a week preset starts on Monday at the day start and its days are production days', () => {
    // Thu 3 Dec 2026 18:00: the week is Mon 30 Nov 06:00 to Mon 7 Dec 06:00, stopped at the end of the running day
    const w = reportWindow(params({ period: 'this_week', template: 'energy_usage' }), NOW, CUT);
    expect(w.from).toBe(T('2026-11-30T06:00:00+05:00'));
    expect(w.to).toBe(T('2026-12-04T06:00:00+05:00'));
    expect(w.grain).toBe('day');
    expect(w.buckets).toHaveLength(4);
    expect(w.buckets[0]).toBe(w.from);
    // daily rows are labelled by the production day they start on
    expect(w.labels).toEqual(['30 Nov', '01 Dec', '02 Dec', '03 Dec']);
    expect(w.periodText).toBe('30 Nov 2026 06:00 to 04 Dec 2026 06:00 (Pakistan Time)');
    expect(w.production).toBe(CUT);
    expect(w.notes).toEqual([]);
  });

  it('today and yesterday are hourly from the day start; this and last month are production months', () => {
    const today = reportWindow(params({ period: 'today', rollup: 'hour' }), NOW, CUT);
    expect([today.from, today.to]).toEqual([
      T('2026-12-03T06:00:00+05:00'),
      T('2026-12-04T06:00:00+05:00'),
    ]);
    expect(today.buckets).toHaveLength(24);
    expect(today.labels[0]).toBe('06:00');
    const y = reportWindow(params({ period: 'yesterday', rollup: 'hour' }), NOW, CUT);
    expect(y.from).toBe(T('2026-12-02T06:00:00+05:00'));
    const month = reportWindow(params({ period: 'this_month', rollup: 'month' }), NOW, CUT);
    expect(month.from).toBe(T('2026-12-01T06:00:00+05:00'));
    expect(month.buckets).toEqual([T('2026-12-01T06:00:00+05:00')]);
    const last = reportWindow(params({ period: 'last_month', rollup: 'day' }), NOW, CUT);
    expect([last.from, last.to]).toEqual([
      T('2026-11-01T06:00:00+05:00'),
      T('2026-12-01T06:00:00+05:00'),
    ]);
    expect(last.buckets).toHaveLength(30);
    expect(last.labels[0]).toBe('01 Nov');
  });

  it('a custom range that starts on a production day start is cut on it; one the user entered is not', () => {
    const cut = reportWindow(
      params({ from: '2026-12-01T06:00:00+05:00', to: '2026-12-03T06:00:00+05:00' }),
      NOW,
      CUT,
    );
    expect(cut.production).toBe(CUT);
    expect(cut.labels).toEqual(['01 Dec', '02 Dec']);
    const entered = reportWindow(params(), NOW, CUT);
    expect(entered.production).toBeNull();
    expect(entered.periodText).toBe('01 Dec 2026 to 03 Dec 2026 (Pakistan Time)');
  });

  it('rolling presets, this year and the Demand report keep their midnight cuts', () => {
    expect(reportWindow(params({ period: 'last_7d' }), NOW, CUT).production).toBeNull();
    expect(reportWindow(params({ period: 'last_30d' }), NOW, CUT).from).toBe(
      T('2026-11-04T00:00:00+05:00'),
    );
    expect(
      reportWindow(params({ period: 'this_year', rollup: 'month' }), NOW, CUT).production,
    ).toBeNull();
    const mdi = reportWindow(params({ template: 'demand_mdi', period: 'this_month' }), NOW, CUT);
    expect(mdi.production).toBeNull();
    expect(mdi.from).toBe(T('2026-12-01T00:00:00+05:00'));
    const mdiRange = reportWindow(
      params({
        template: 'demand_mdi',
        from: '2026-12-01T06:00:00+05:00',
        to: '2026-12-03T06:00:00+05:00',
      }),
      NOW,
      CUT,
    );
    expect(mdiRange.production).toBeNull();
  });

  it('without a calendar a report is cut at midnight, as before', () => {
    const w = reportWindow(params({ period: 'this_week' }), NOW);
    expect(w.from).toBe(T('2026-11-30T00:00:00+05:00'));
    expect(w.production).toBeNull();
  });

  it('a day start of 00:00 is the midnight window of old', () => {
    const midnight: PeriodCut = {
      rules: [
        {
          ...DEFAULT_CALENDAR_RULE,
          dayStart: '00:00',
          shifts: [{ name: 'A', start: '00:00', lengthMinutes: 1440 }],
        },
      ],
      timeZone: 'Asia/Karachi',
    };
    const w = reportWindow(params({ period: 'this_week' }), NOW, midnight);
    expect(w.production).toBeNull();
    expect(w.from).toBe(T('2026-11-30T00:00:00+05:00'));
  });

  it('a production window longer than 62 days is cut at midnight and says so', () => {
    const w = reportWindow(
      params({ from: '2026-09-01T06:00:00+05:00', to: '2026-12-01T06:00:00+05:00' }),
      NOW,
      CUT,
    );
    expect(w.production).toBeNull();
    expect(w.notes.join(' ')).toContain('62 days');
  });

  it('refuses a day start that is not a whole hour instead of approximating', () => {
    const half: PeriodCut = {
      rules: [
        {
          ...DEFAULT_CALENDAR_RULE,
          dayStart: '06:30',
          shifts: [{ name: 'A', start: '06:30', lengthMinutes: 1440 }],
        },
      ],
      timeZone: 'Asia/Karachi',
    };
    expect(() => reportWindow(params({ period: 'today', rollup: 'hour' }), NOW, half)).toThrow(
      ReportError,
    );
  });

  it('reads the calendar through the ports, and stays on midnight when the ports have none', async () => {
    const { ports } = portsWith(hourlyTotal(48));
    const w = await reportWindowFor(
      ports,
      params({ period: 'today', rollup: 'hour' }),
      NOW,
      signal,
    );
    expect(w.from).toBe(T('2026-12-03T06:00:00+05:00'));
    const plain = fakePorts({ now: NOW });
    const m = await reportWindowFor(
      plain,
      params({ period: 'today', rollup: 'hour' }),
      NOW,
      signal,
    );
    expect(m.from).toBe(T('2026-12-03T00:00:00+05:00'));
  });

  it('adds hours up into production days and months, and leaves hours alone', () => {
    const w = reportWindow(
      params({ from: '2026-12-01T06:00:00+05:00', to: '2026-12-03T06:00:00+05:00' }),
      NOW,
      CUT,
    );
    expect(energyReadGrain(w)).toBe('hour');
    const shaped = shapeEnergy(w, hourlyTotal(48));
    const series = shaped.devices[0]!.series;
    expect(series.map((b) => b.ts)).toEqual([
      new Date(T('2026-12-01T06:00:00+05:00')).toISOString(),
      new Date(T('2026-12-02T06:00:00+05:00')).toISOString(),
    ]);
    expect(series.map((b) => b.energy)).toEqual(['240000', '240000']);
    expect(series.every((b) => b.complete)).toBe(true);
    const hourly = reportWindow(
      params({
        from: '2026-12-01T06:00:00+05:00',
        to: '2026-12-02T06:00:00+05:00',
        rollup: 'hour',
      }),
      NOW,
      CUT,
    );
    expect(energyReadGrain(hourly)).toBe('hour');
    const same = hourlyTotal(24);
    expect(shapeEnergy(hourly, same)).toBe(same);
  });
});

describe('the report templates on the production day (F-1c)', () => {
  const range = { from: '2026-12-01T06:00:00+05:00', to: '2026-12-03T06:00:00+05:00' };

  it('Energy Usage: daily rows are production days, the header shows the times, the total is the hours added up', async () => {
    const { ports, asked } = portsWith(hourlyTotal(48));
    const m = await energyUsageTemplate().build(
      ports,
      params({ template: 'energy_usage', ...range }),
      signal,
    );
    expect(ReportModelSchema.safeParse(m).success).toBe(true);
    expect(asked).toEqual(['hour']);
    expect(m.meta.periodText).toBe('01 Dec 2026 06:00 to 03 Dec 2026 06:00 (Pakistan Time)');
    expect(m.subtitle).toBe('Daily energy, 01 Dec 2026 06:00 to 03 Dec 2026 06:00');
    expect(m.table.rows.map((r) => [r[0], r[1]])).toEqual([
      ['01 Dec', 240],
      ['02 Dec', 240],
    ]);
    expect(m.table.totalRow?.[1]).toBe(480);
    expect(m.kpis[0]!.value).toBe('480');
  });

  it('Energy Usage: a custom range between midnights is unchanged (day grain, midnight text)', async () => {
    const { ports, asked } = portsWith(
      nodeEnergyOf(siteHierarchy(), { D_TOT: [10_000, 20_000, 30_000] }),
    );
    const m = await energyUsageTemplate().build(
      ports,
      params({ template: 'energy_usage' }),
      signal,
    );
    expect(asked).toEqual(['day']);
    expect(m.meta.periodText).toBe('01 Dec 2026 to 03 Dec 2026 (Pakistan Time)');
    expect(m.table.rows.map((r) => r[0])).toEqual(['01 Dec', '02 Dec', '03 Dec']);
    void DAY1;
    void siteIso;
  });

  it('Power Factor and CO2 read hours and show production days', async () => {
    const answer = hourlyTotal(48);
    const react: NodeEnergy = {
      ...answer,
      tagKey: 'e_react_del',
      unit: 'kvarh',
      devices: answer.devices.map((d) => ({ ...d, tagKey: 'e_react_del', unit: 'VARh' })),
    };
    const { ports } = portsWith(answer);
    const pf = await powerFactorTemplate().build(
      {
        ...ports,
        nodeEnergy: (q, s) =>
          q.tagKey === 'e_react_del' ? Promise.resolve(react) : ports.nodeEnergy(q, s),
      },
      params({ template: 'power_factor', ...range }),
      signal,
    );
    expect(pf.meta.periodText).toContain('01 Dec 2026 06:00');
    expect(pf.table.rows.map((r) => r[0])).toEqual(['01 Dec', '02 Dec']);
    const co2 = await co2Template.build(
      {
        ...ports,
        siteSettings: () => Promise.resolve({ contractMdiKw: null, emissionFactorKgPerKwh: 0.5 }),
      },
      params({ template: 'co2', ...range }),
      signal,
    );
    expect(co2.meta.periodText).toContain('06:00');
    expect(co2.table.rows.map((r) => r[0])).toEqual(['01 Dec', '02 Dec']);
  });
});

describe('CO2 on the production day', () => {
  const range = { from: '2026-12-01T06:00:00+05:00', to: '2026-12-03T06:00:00+05:00' };
  const build = async (answer: NodeEnergy) => {
    const { ports } = portsWith(answer);
    return co2Template.build(
      {
        ...ports,
        siteSettings: () => Promise.resolve({ contractMdiKw: null, emissionFactorKgPerKwh: 0.5 }),
      },
      params({ template: 'co2', ...range }),
      signal,
    );
  };
  const NOTE = 'Some periods have incomplete meter data; their energy may be understated.';

  it('a production day with a whole hour missing keeps the incomplete-data note', async () => {
    const full = hourlyTotal(48);
    expect((await build(full)).notes).not.toContain(NOTE);
    // the hour from 1 Dec 10:00 has no row at all; every hour that is there is complete
    const gap: NodeEnergy = {
      ...full,
      devices: full.devices.map((d) => ({ ...d, series: d.series.filter((_b, i) => i !== 4) })),
    };
    expect((await build(gap)).notes).toContain(NOTE);
  });
});

describe('the list templates and the Demand report', () => {
  const weekStart = new Date(T('2026-11-30T06:00:00+05:00'));

  it('Alarm Summary reads the alarms of the production week', async () => {
    const asked: { from: Date; to: Date }[] = [];
    const { ports } = portsWith(hourlyTotal(48));
    const m = await alarmSummaryTemplate.build(
      {
        ...ports,
        alarmPage: (q) => {
          asked.push({ from: q.from, to: q.to });
          return Promise.resolve({ items: [], next: null });
        },
      },
      params({ template: 'alarm_summary', period: 'this_week' }),
      signal,
    );
    expect(asked).toEqual([{ from: weekStart, to: new Date(T('2026-12-04T06:00:00+05:00')) }]);
    expect(m.meta.periodText).toContain('30 Nov 2026 06:00');
  });

  it('Data Health counts availability from the production-day start', async () => {
    const asked: Date[] = [];
    const { ports } = portsWith(hourlyTotal(48));
    const m = await dataHealthTemplate.build(
      {
        ...ports,
        availability: (q) => {
          asked.push(q.from);
          return Promise.resolve([]);
        },
        liveStatus: () => Promise.resolve([]),
      },
      params({ template: 'data_health', period: 'this_week' }),
      signal,
    );
    expect(asked).toEqual([weekStart]);
    expect(m.meta.periodText).toContain('30 Nov 2026 06:00');
  });

  it('Data Health stops at now in a running week, and at the week end at the day start in a closed one', async () => {
    const asked: { from: Date; to: Date }[] = [];
    const { ports } = portsWith(hourlyTotal(48));
    const p = {
      ...ports,
      availability: (q: { from: Date; to: Date }) => {
        asked.push({ from: q.from, to: q.to });
        return Promise.resolve([]);
      },
      liveStatus: () => Promise.resolve([]),
    };
    for (const period of ['this_week', 'last_week'] as const)
      await dataHealthTemplate.build(p, params({ template: 'data_health', period }), signal);
    expect(asked).toEqual([
      { from: weekStart, to: new Date(NOW) },
      { from: new Date(T('2026-11-23T06:00:00+05:00')), to: weekStart },
    ]);
  });

  it('Demand: this month is the calendar month from the 1st at 00:00, and says so', async () => {
    const { ports } = portsWith(hourlyTotal(48));
    const p = params({ template: 'demand_mdi', period: 'this_month' });
    const w = await reportWindowFor(ports, p, NOW, signal);
    expect(w.from).toBe(T('2026-12-01T00:00:00+05:00'));
    const m = await demandMdiTemplate().build(ports, p, signal);
    expect(m.notes).toContain(DEMAND_MONTH_NOTE);
  });

  it('Last week is the previous production week', () => {
    const w = reportWindow(params({ period: 'last_week' }), NOW, CUT);
    expect(w.periodText).toBe('23 Nov 2026 06:00 to 30 Nov 2026 06:00 (Pakistan Time)');
    expect(w.buckets).toHaveLength(7);
  });
});

describe('every finished report at the 62-day limit', () => {
  const NOTE =
    'This period is longer than 62 days, so its days and months are cut at midnight, not on the production day.';
  const from = '2026-09-01T06:00:00+05:00';
  const days62 = { from, to: '2026-11-02T06:00:00+05:00' };
  const days63 = { from, to: '2026-11-03T06:00:00+05:00' };
  const templates = {
    energy_usage: energyUsageTemplate(),
    power_factor: powerFactorTemplate(),
    co2: co2Template,
    alarm_summary: alarmSummaryTemplate,
    data_health: dataHealthTemplate,
    demand_mdi: demandMdiTemplate(),
  } as const;
  const build = async (id: keyof typeof templates, range: { from: string; to: string }) => {
    const { ports } = portsWith(hourlyTotal(48));
    return templates[id].build(
      {
        ...ports,
        siteSettings: () => Promise.resolve({ contractMdiKw: null, emissionFactorKgPerKwh: 0.5 }),
        availability: () => Promise.resolve([]),
        liveStatus: () => Promise.resolve([]),
        alarmPage: () => Promise.resolve({ items: [], next: null }),
      },
      params({ template: id, ...range }),
      signal,
    );
  };
  const onProductionDay = Object.keys(templates).filter(
    (id) => id !== 'demand_mdi',
  ) as (keyof typeof templates)[];

  it.each(onProductionDay)(
    '%s: 62 days has no note, and the header shows the times',
    async (id) => {
      const m = await build(id, days62);
      expect(m.meta.periodText).toBe('01 Sep 2026 06:00 to 02 Nov 2026 06:00 (Pakistan Time)');
      expect(m.notes).not.toContain(NOTE);
    },
  );

  it.each(onProductionDay)(
    '%s: 63 days says it is cut at midnight, and the header shows the times read',
    async (id) => {
      const m = await build(id, days63);
      expect(m.meta.periodText).toBe('01 Sep 2026 06:00 to 03 Nov 2026 06:00 (Pakistan Time)');
      expect(m.notes).toContain(NOTE);
      expect(m.notes).toContain('The first period is partial: it starts inside the period.');
    },
  );

  it('demand_mdi keeps midnight at both lengths and has no such note', async () => {
    for (const range of [days62, days63])
      expect((await build('demand_mdi', range)).notes).not.toContain(NOTE);
  });
});

describe('the day start moved from 00:00 to 06:00 inside the period', () => {
  const day = (start: string, effectiveFrom: string | null) => ({
    ...DEFAULT_CALENDAR_RULE,
    effectiveFrom,
    dayStart: start,
    shifts: [{ name: 'A', start, lengthMinutes: 1440 }],
  });
  // from Wed 2 Dec the day starts at 06:00, so Tue 1 Dec runs 00:00 to Wed 06:00
  const moved: PeriodCut = {
    rules: [day('00:00', null), day('06:00', '2026-12-02')],
    timeZone: 'Asia/Karachi',
  };

  it('the report changes over on the day, like the screens', () => {
    const screen = resolvePeriod('this_week', NOW, 'none', moved);
    const w = reportWindow(params({ period: 'this_week' }), NOW, moved);
    expect(w.production).toBe(moved);
    expect(w.buckets).toEqual(screen.buckets.slice(0, w.buckets.length));
    expect(w.buckets.slice(1, 4)).toEqual(
      ['2026-12-01T00:00:00+05:00', '2026-12-02T06:00:00+05:00', '2026-12-03T06:00:00+05:00'].map(
        T,
      ),
    );
    // the web sends the preset as the range it resolved to: the same window
    const sent = reportWindow(
      params({ from: '2026-11-30T00:00:00+05:00', to: '2026-12-04T06:00:00+05:00' }),
      NOW,
      moved,
    );
    expect(sent.buckets).toEqual(w.buckets);
    expect(sent.periodText).toBe('30 Nov 2026 00:00 to 04 Dec 2026 06:00 (Pakistan Time)');
  });

  it('a range entered between midnights stays on midnight', () => {
    const w = reportWindow(params(), NOW, moved);
    expect(w.production).toBeNull();
  });
});
