import { describe, expect, it } from 'vitest';
import { ReportParamsSchema } from '@qtech-ems/contracts';
import { ApiError } from '@/shared/api/client';
import {
  REPORT_SERVICE_DOWN,
  SAVE_LIMIT_BYTES,
  reportErrorText,
  reportParams,
  tooLargeToSave,
} from './api';
import { templateById } from './templates';
import type { RunParams } from './useEnergyReport';

const run = (selection: string[]): RunParams => ({
  id: 1,
  now: Date.parse('2026-12-03T16:16:00Z'),
  selection,
  preset: 'last_30d',
  from: Date.parse('2026-11-03T19:00:00Z'),
  to: Date.parse('2026-12-03T19:00:00Z'),
  rollup: 'day',
  generatedBy: 'x',
});

describe('report request', () => {
  it('sends the shown period as an explicit range, and the ticked meters as they are (empty = site total)', () => {
    const tpl = templateById('demand_mdi')!;
    const empty = reportParams(tpl, run([]), 'site1');
    expect(empty).toMatchObject({
      template: 'demand_mdi',
      siteId: 'site1',
      sources: [],
      period: 'custom',
      from: '2026-11-04T00:00:00+05:00',
      to: '2026-12-04T00:00:00+05:00',
      rollup: 'day',
    });
    expect(ReportParamsSchema.safeParse(empty).success).toBe(true);
    const some = reportParams(tpl, run(['area-a', 'unassigned:mtr-7', 'retired:old-node']), null);
    expect(some.sources).toEqual([
      { kind: 'node', id: 'area-a' },
      { kind: 'device', id: 'mtr-7' },
      { kind: 'node', id: 'old-node' },
    ]);
    expect('siteId' in some).toBe(false);
    expect(ReportParamsSchema.safeParse(some).success).toBe(true);
  });
});

describe('report error text', () => {
  const api = (status: number, message: string) =>
    new ApiError(status, { statusCode: status, error: 'x', message }, message);
  it('shows the 429 "one preview at a time" message and other refusals in the server words', () => {
    const busy = 'You already have a preview running. Wait for it to finish, then try again.';
    expect(reportErrorText(api(429, busy))).toBe(busy);
    expect(
      reportErrorText(api(422, 'This report is too large to preview. Shorten the period.')),
    ).toMatch(/too large/);
  });
  it('shows the server words for 403, and the generic report-service line for 400', () => {
    expect(reportErrorText(api(403, 'Your role cannot run reports'))).toBe(
      'Your role cannot run reports',
    );
    expect(reportErrorText(api(400, 'sources.0.id: Too small'))).toBe(REPORT_SERVICE_DOWN);
  });
  it('measures a save body against the API limit', () => {
    expect(tooLargeToSave({ doc: 'x' })).toBe(false);
    expect(tooLargeToSave({ doc: 'x'.repeat(SAVE_LIMIT_BYTES) })).toBe(true);
  });
  it('says the service did not answer for anything else', () => {
    expect(reportErrorText(api(503, 'down'))).toBe(REPORT_SERVICE_DOWN);
    expect(reportErrorText(new TypeError('Failed to fetch'))).toBe(REPORT_SERVICE_DOWN);
  });
});
