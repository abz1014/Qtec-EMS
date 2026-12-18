import { EnergyAverageTooBigException } from '../hierarchy/energy-average.service';
import { ReportError } from './report.model';
import { ReportPortsService } from './report-ports.service';

describe('ReportPortsService.energyAverage', () => {
  const q = {
    siteId: 's1',
    deviceIds: ['a'],
    from: Date.UTC(2026, 0, 1),
    to: Date.UTC(2026, 1, 1),
    unit: 'day' as const,
    now: Date.UTC(2026, 1, 2),
  };
  const make = (average: unknown) => {
    const args: unknown[] = Array.from({ length: 10 }, () => null);
    args[9] = average;
    return new (ReportPortsService as unknown as new (...a: unknown[]) => ReportPortsService)(
      ...args,
    );
  };

  it('a request that is too big becomes a plain 422 report refusal (screen preview, PDF and Excel runs)', async () => {
    const ports = make({
      average: () => Promise.reject(new EnergyAverageTooBigException()),
    });
    const err = await ports.energyAverage(q, new AbortController().signal).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReportError);
    expect((err as ReportError).status).toBe(422);
    expect((err as ReportError).message).toContain('too big for one report');
    expect((err as ReportError).message).toContain('shorter period or fewer areas');
  });

  it('any other failure passes through unchanged', async () => {
    const boom = new Error('db down');
    const ports = make({ average: () => Promise.reject(boom) });
    await expect(ports.energyAverage(q, new AbortController().signal)).rejects.toBe(boom);
  });
});
