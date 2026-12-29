import type { MeterReplacementRepository } from '../app-db/meter-replacement.repositories';
import type { AppDbService } from '../app-db/app-db.service';
import { PgEnergyReviewRepository } from '../app-db/pg-energy-review.repositories';
import type { AppConfig } from '../config';
import { EnergyGuardService } from './energy-guard.service';
import { heldReportNotes } from './held-report-note';

const q = { deviceIds: ['d1'], tagKeys: ['e_act_del'], from: new Date(0), to: new Date(1) };

describe('the note of a report on held readings', () => {
  it('says nothing when nothing is held and nothing waits', () => {
    expect(heldReportNotes({ open: [], waiting: 0 })).toEqual([]);
  });

  it('adds up the readings, names three meters at most and counts the waiting decisions', () => {
    const open = ['A', 'B', 'C', 'D', 'E'].map((name) => ({ name, readings: 6000 }));
    expect(heldReportNotes({ open, waiting: 2 })).toEqual([
      '30,000 readings were held for review when this report was made (A, B, C and 2 more). They are not counted.',
      '2 decisions on held readings were not in the totals yet when this report was made.',
    ]);
  });

  it('says "and N more" only past three names, and lists a name two meters share once', () => {
    const line = (names: string[]) =>
      heldReportNotes({ open: names.map((name) => ({ name, readings: 1 })), waiting: 0 })[0];
    expect(line(['A', 'B', 'C'])).toContain('(A, B, C).');
    expect(line(['A', 'B', 'C', 'D'])).toContain('(A, B, C and 1 more).');
    expect(line(['Meter', 'Meter', 'Meter', 'Meter'])).toContain('4 readings');
    expect(line(['Meter', 'Meter', 'Meter', 'Meter'])).toContain('(Meter).');
  });

  it('stays within the 500 characters of a note and keeps its end, however long the names are', () => {
    const open = Array.from({ length: 200 }, (_, i) => ({
      name: `${i} ${'long meter name '.repeat(9)}`.slice(0, 140),
      readings: 1000,
    }));
    for (const some of [open.slice(0, 1), open.slice(0, 3), open]) {
      const [line] = heldReportNotes({ open: some, waiting: 0 });
      expect(line!.length).toBeLessThanOrEqual(500);
      expect(line).toMatch(/…[^]*\). (It is|They are) not counted\.$/);
    }
    // two names that differ only past the cut are still two meters
    const twins = ['A', 'B', 'C', 'D'].map((x) => ({ name: 'n'.repeat(80) + x, readings: 1 }));
    expect(heldReportNotes({ open: twins, waiting: 0 })[0]).toContain('and 1 more');
  });

  it('is empty on SQL Server and for a report without meters, with nothing read', async () => {
    const never = new PgEnergyReviewRepository({} as AppDbService);
    const service = (dbEngine: string) =>
      new EnergyGuardService(never, { dbEngine } as AppConfig, {} as MeterReplacementRepository);
    await expect(service('mssql').reportNotes(q)).resolves.toEqual([]);
    await expect(service('postgres').reportNotes({ ...q, deviceIds: [] })).resolves.toEqual([]);
  });
});
