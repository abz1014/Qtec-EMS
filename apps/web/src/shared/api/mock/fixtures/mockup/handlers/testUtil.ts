import { resolvePeriod, type PeriodPreset } from '@qtech-ems/contracts';
import type { MockHandler } from '../../../handlers/types';
import { MOCKUP_NOW } from '../demo-data';
import { fromF1, toF1 } from './fxCommon';

/** Shared helpers of the FX2 handler tests. */
export const NOW_REAL = fromF1(MOCKUP_NOW);

export async function ask(
  handler: MockHandler,
  path: string,
  search = '',
  method = 'GET',
  body?: unknown,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: tests index into the JSON body
): Promise<{ status: number; body: any } | undefined> {
  const url = new URL(`http://x/api/v1${path}${search}`);
  const r = handler({ path, url, method, body, headers: new Headers() });
  return r ? { status: r.status, body: await r.json() } : undefined;
}

/** A period at the frozen clock: the query string and the same range as demo-data (F1) times. */
export function period(preset: PeriodPreset, extra = '') {
  const p = resolvePeriod(preset, NOW_REAL);
  const { from, to } = p.current;
  return {
    p,
    from: toF1(from),
    to: toF1(to),
    q: `?from=${encodeURIComponent(new Date(from).toISOString())}&to=${encodeURIComponent(new Date(to).toISOString())}&grain=${p.grain}${extra}`,
  };
}

/** The presets the mockup pages use. */
export const MOCKUP_PRESETS: PeriodPreset[] = [
  'this_week_over_last',
  'last_12m_over_prev',
  'last_7d',
  'last_30d',
  'this_month',
  'this_year',
  'today',
];
