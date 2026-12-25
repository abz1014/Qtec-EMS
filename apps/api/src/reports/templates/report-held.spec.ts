import type { ReportModel, ReportParams } from '@qtech-ems/contracts';
import { APP_POOL_WAIT_MS } from '../../app-db/app-db.service';
import { HELD_CHECK_LIMIT_MS } from '../../energy-guard/held-check-limit';
import { HELD_NOTE_FAILED } from '../../energy-guard/held-report-note';
import { renderPdf } from '../render/pdf';
import { co2Template } from './co2';
import { energyUsageTemplate } from './energy-usage';
import { powerFactorTemplate } from './power-factor';
import type { ReportDataPorts } from './report-scope';
import { fakePorts, params } from './template.fixtures';

const LINE = '1 reading was held for review when this report was made (A). It is not counted.';
const signal = new AbortController().signal;
const TEMPLATES = [
  ['energy_usage', energyUsageTemplate(), ['e_act_del']],
  ['co2', co2Template, ['e_act_del']],
  ['power_factor', powerFactorTemplate(), ['e_act_del', 'e_react_del']],
] as const;

type Query = Parameters<NonNullable<ReportDataPorts['heldNotes']>>[0];

const ports = (lines: string[] | null, asked: Query[] = []): ReportDataPorts => ({
  ...fakePorts(),
  ...(lines
    ? {
        heldNotes: (q: Query) => {
          asked.push(q);
          return Promise.resolve(lines);
        },
      }
    : {}),
});

// a check that keeps a connection longer than others wait for one makes them fail
it('the held check gives up before a wait for an app database connection does', () => {
  expect(HELD_CHECK_LIMIT_MS).toBeLessThan(APP_POOL_WAIT_MS);
});

describe.each(TEMPLATES)('held readings in the %s report', (id, template, tags) => {
  const p: ReportParams = params({ template: id, includeQuality: false });
  const build = (x: ReportDataPorts): Promise<ReportModel> => template.build(x, p, signal);

  it('asks for the counters and the period of the report and prints the line first', async () => {
    const asked: Query[] = [];
    const m = await build(ports([LINE], asked));
    // shown with the quality notes off too
    expect(m.notes[0]).toBe(LINE);
    expect(asked).toEqual([
      {
        deviceIds: expect.any(Array),
        tagKeys: tags,
        from: Date.parse(p.from!),
        to: Date.parse(p.to!),
      },
    ]);
    expect(asked[0]!.deviceIds.length).toBeGreaterThan(0);
  });

  it('a held list that cannot be read is said in the report, never an error', async () => {
    const m = await build({
      ...fakePorts(),
      heldNotes: () => Promise.reject(new Error('relation does not exist')),
    });
    expect(m.notes[0]).toBe(HELD_NOTE_FAILED);
  });

  it('a stopped report stays stopped', async () => {
    const stop = new AbortController();
    const x: ReportDataPorts = {
      ...fakePorts(),
      heldNotes: () => {
        stop.abort();
        return Promise.reject(new Error('cancelled'));
      },
    };
    await expect(template.build(x, p, stop.signal)).rejects.toThrow();
  });

  it('a check that never answers is stopped after 2 s and said in the report', async () => {
    let asked: AbortSignal | undefined;
    const m = await build({
      ...fakePorts(),
      heldNotes: (_q, s) => {
        asked = s;
        return new Promise<string[]>(() => undefined);
      },
    });
    expect(m.notes[0]).toBe(HELD_NOTE_FAILED);
    // the port is told to stop, so the database query is cancelled
    expect(asked!.aborted).toBe(true);
  }, 8000);

  it('a report cancelled while the check hangs is cancelled, not given the line', async () => {
    const stop = new AbortController();
    const x: ReportDataPorts = {
      ...fakePorts(),
      heldNotes: () => {
        setTimeout(() => stop.abort(), 20);
        return new Promise<string[]>(() => undefined);
      },
    };
    const started = Date.now();
    await expect(template.build(x, p, stop.signal)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('with nothing held the model and the PDF are what they were', async () => {
    const before = await build(ports(null));
    const after = await build(ports([]));
    expect(after).toEqual(before);
    const bytes = async (m: ReportModel) => (await renderPdf(m, { compress: false })).toString();
    // the file id is drawn from the clock
    const fixed = (s: string) => s.replace(/\/ID \[<[0-9a-f]+> <[0-9a-f]+>\]/, '/ID');
    expect(fixed(await bytes(after))).toBe(fixed(await bytes(before)));
  });
});
