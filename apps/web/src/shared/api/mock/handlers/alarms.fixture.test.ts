import { describe, expect, it } from 'vitest';
import { areaOf, fmtDateTime, fmtDuration, fmtValueVsLimit } from '@/features/alarms/v2/model';
import { countAlarmsAd3 } from '@/shared/alarms';
import { createMockupData } from '../fixtures/mockup/demo-data';
import { fixtureHierarchyDoc } from '../fixtures/mockup/handlers/topology';
import { createAlarmsV2Handler, fixtureAlarmsSource, fixtureEvents } from './alarms';

// 03 Dec 2026 21:16:29 PKT, the clock of the reference shots.
const SHOT_NOW = Date.parse('2026-12-03T16:16:29Z');

function setup() {
  const d = createMockupData();
  const src = fixtureAlarmsSource(d, fixtureHierarchyDoc());
  return { d, src, handler: createAlarmsV2Handler(src, true) };
}

describe('fixture alarms (mockup demo data as the v2 API)', () => {
  it('has the six active alarms of shot 17, newest first, with the mockup texts', () => {
    const { src } = setup();
    const active = src
      .alarms()
      .filter((a) => a.state === 'active')
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    expect(active).toHaveLength(6);
    const row = (i: number) => {
      const a = active[i]!;
      return [
        a.priority[0]!.toUpperCase(),
        fmtDateTime(Date.parse(a.startedAt)),
        a.deviceName,
        areaOf(a),
        a.detail['message'],
        fmtValueVsLimit(a),
        fmtDuration(a, SHOT_NOW),
      ];
    };
    expect(row(0)).toEqual([
      'M',
      '03 Dec 2026 13:36',
      'Extruder B2',
      'Area B',
      'Voltage L-N low (phase B)',
      '216.2 V vs 218.5 V',
      'ongoing 7.7 h',
    ]);
    expect(row(1)).toEqual([
      'L',
      '03 Dec 2026 12:42',
      'Main Incomer',
      'Transformer 11/0.4 kV',
      'Frequency low',
      '49.62 Hz vs 49.70 Hz',
      'ongoing 8.6 h',
    ]);
    expect(row(2)).toEqual([
      'H',
      '03 Dec 2026 11:30',
      'Main Incomer',
      'Transformer 11/0.4 kV',
      'Demand above 90 % of contract MDI',
      '1,035 kW vs 990 kW',
      'ongoing 9.8 h',
    ]);
    expect(row(5)).toEqual([
      'L',
      '03 Dec 2026 04:54',
      'Compressor B1',
      'Area B',
      'Power factor below 0.90',
      '0.86 vs 0.90',
      'ongoing 16.4 h',
    ]);
    expect(active.map((a) => a.acknowledgedAt !== null)).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
  });

  it('counts follow AD-B3: the header shows H3/M2/L3 (DEV-020), the mockup shows 2/2/2', () => {
    const { src } = setup();
    const c = countAlarmsAd3(src.alarms(), SHOT_NOW);
    expect([c.high, c.medium, c.low]).toEqual([3, 2, 3]);
    const plain = src.alarms().filter((a) => a.state === 'active');
    expect([
      plain.filter((a) => a.priority === 'high').length,
      plain.filter((a) => a.priority === 'medium').length,
      plain.filter((a) => a.priority === 'low').length,
    ]).toEqual([2, 2, 2]);
  });

  it('acknowledging through the API writes to the dataset and bumps the revision', async () => {
    const { handler, src } = setup();
    const id = src.alarms().find((a) => a.state === 'active' && a.acknowledgedAt === null)!.id;
    const url = new URL('/api/v1/alarms/' + id + '/ack', 'http://x');
    const res = handler({
      path: url.pathname.replace('/api/v1', ''),
      url,
      method: 'POST',
      body: { note: 'ok' },
      headers: new Headers(),
    })!;
    expect(res.status).toBe(200);
    const after = src.alarms().find((a) => a.id === id)!;
    expect(after.acknowledgedAt).not.toBeNull();
    expect(after.ackNote).toBe('ok');
    expect(after.revision).toBe(2);
  });

  it('events are the mockup system events', () => {
    const e = fixtureEvents(createMockupData());
    expect(e).toHaveLength(13);
    expect(e.find((x) => x.detail['message'] === 'Backup completed')!.kind).toBe('backup');
    expect(e.find((x) => /watchdog restarted/i.test(String(x.detail['message'])))!.kind).toBe(
      'watchdog_restart',
    );
  });
});
