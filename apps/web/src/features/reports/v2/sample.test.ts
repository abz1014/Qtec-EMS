import { describe, expect, it } from 'vitest';
import { REPORT_PREVIEW_TEMPLATES } from '@qtech-ems/contracts';
import { sampleView, type SampleInput } from './sample';
import { TEMPLATES } from './templates';

const site = (iso: string) => Date.parse(`${iso}T00:00:00+05:00`);
const base = {
  from: site('2026-11-04'),
  to: site('2026-12-04'),
  grain: 'day' as const,
  meters: ['Meter A', 'Meter B'],
  now: Date.parse('2026-12-03T21:16:29+05:00'),
};

/** The five templates that were Preview before B5.6c: the mock API still builds their bodies from sampleView. */
const SAMPLED = [
  'demand_mdi',
  'power_factor',
  'data_health',
  'alarm_summary',
  'co2',
] as const satisfies readonly SampleInput['template'][];

describe('Sample bodies (the mock API)', () => {
  it('no template carries the Preview badge any more', () => {
    expect(TEMPLATES.filter((t) => t.preview)).toEqual([]);
    expect(REPORT_PREVIEW_TEMPLATES).toEqual([]);
  });

  it.each(SAMPLED)('%s is deterministic and fills its table', (template) => {
    const a = sampleView({ ...base, template });
    const b = sampleView({ ...base, template });
    expect(a).toEqual(b);
    expect(a.kpis.length).toBeGreaterThanOrEqual(4);
    expect(a.rows.length).toBeGreaterThan(0);
    expect(a.headers.length).toBe(a.rows[0]!.length);
  });

  it('never invents periods after the clock', () => {
    const v = sampleView({ ...base, template: 'co2', to: site('2026-12-31') });
    expect(v.rows.length).toBe(30);
  });

  it('uses the meters it is given, none hard-coded', () => {
    const v = sampleView({ ...base, template: 'data_health', meters: ['Only One'] });
    expect(v.rows.map((r) => r[0])).toEqual(['Only One']);
  });
});
