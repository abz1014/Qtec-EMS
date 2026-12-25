import { BadRequestException } from '@nestjs/common';
import { LIBRARY_KINDS, LIBRARY_WRITABLE_KINDS } from '@qtech-ems/contracts';
import { DOC_VALIDATORS, docSchemaVersion, validateLibraryDoc } from './doc-validators';

/** A stored W6 energy-usage report run (the shape the report page saves). */
const W6_REPORT = {
  schemaVersion: 1,
  template: 'energy_usage',
  siteId: 's1',
  siteName: 'Site',
  tz: 'Asia/Karachi',
  generatedAt: '2026-12-03T10:00:00+05:00',
  generatedBy: 'u-operator',
  period: {
    preset: 'month_prev',
    label: 'Last month',
    from: '2026-11-01T00:00:00+05:00',
    to: '2026-12-01T00:00:00+05:00',
  },
  rollup: 'day',
  tagKey: 'e_act_del',
  unit: 'kWh',
  includeQuality: true,
  sources: [
    {
      id: 'n1',
      label: 'Main Incomer',
      mode: 'total',
      meterCount: 1,
      total: 12.5,
      complete: true,
      partialBuckets: 0,
      gapBuckets: 0,
      resetBuckets: 0,
      missingBuckets: 0,
    },
  ],
  buckets: [{ ts: '2026-11-01T00:00:00+05:00', values: [12.5], flags: 0 }],
  notes: [],
};

describe('library doc validators', () => {
  it('has a validator for every library kind, and every kind is writable', () => {
    expect(Object.keys(DOC_VALIDATORS).sort()).toEqual([...LIBRARY_KINDS].sort());
    expect([...LIBRARY_WRITABLE_KINDS].sort()).toEqual([...LIBRARY_KINDS].sort());
    for (const k of LIBRARY_KINDS) expect(docSchemaVersion(k)).toBe(1);
  });

  it('a stored W6 report doc still validates unchanged', () => {
    expect(validateLibraryDoc('report', W6_REPORT)).toMatchObject({ template: 'energy_usage' });
  });

  it('keeps the mark that the sources of a report run do not overlap (the Saved Reports total depends on it)', () => {
    expect(validateLibraryDoc('report', { ...W6_REPORT, sourcesDisjoint: true })).toMatchObject({
      sourcesDisjoint: true,
    });
    expect(validateLibraryDoc('report', W6_REPORT)).not.toHaveProperty('sourcesDisjoint');
  });

  it('rejects an invalid doc of each kind with 400 and formatIssues text', () => {
    const secret = 'hunter2-secret';
    const bad: Record<string, unknown> = {
      dashboard: { id: 'x', name: 'x', schemaVersion: 1, gadgets: secret },
      report: { schemaVersion: 1, template: secret },
      trend: { schemaVersion: 1, series: secret },
      alarm_view: { schemaVersion: 1, view: secret },
    };
    for (const kind of LIBRARY_KINDS) {
      let err: unknown;
      try {
        validateLibraryDoc(kind, bad[kind]);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(BadRequestException);
      const e = err as BadRequestException;
      expect(e.getStatus()).toBe(400);
      expect(e.message).toMatch(/^doc: \S+: /);
      expect(e.message).not.toContain(secret);
    }
  });

  it('a trend doc is not an alarm view and an alarm view is not a trend (400)', () => {
    const trend = {
      schemaVersion: 1,
      series: [{ source: { kind: 'device', id: 'd1' }, tagKey: 'p' }],
    };
    const view = { schemaVersion: 1, view: 'active' };
    expect(() => validateLibraryDoc('alarm_view', trend)).toThrow(BadRequestException);
    expect(() => validateLibraryDoc('trend', view)).toThrow(BadRequestException);
    expect(() => validateLibraryDoc('alarm_view', { ...view, foo: 1 })).toThrow(
      BadRequestException,
    );
  });

  it('fills defaults for trend and alarm_view', () => {
    expect(
      validateLibraryDoc('trend', {
        schemaVersion: 1,
        series: [{ source: { kind: 'device', id: 'd1' }, tagKey: 'p_total' }],
      }),
    ).toMatchObject({ period: 'last_24h', live: false });
    expect(validateLibraryDoc('alarm_view', { schemaVersion: 1, view: 'active' })).toMatchObject({
      view: 'active',
      shelved: 'exclude',
    });
  });
});
