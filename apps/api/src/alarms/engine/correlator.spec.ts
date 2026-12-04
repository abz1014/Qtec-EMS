import { AlarmEngineCore } from './engine';
import { Correlator, incidentSignature, incidentTitle } from './correlator';
import type { EngineOutput } from './state';
import { S, T0, d, hiRule, incidents } from './testkit';

const meters = (n: number) => Array.from({ length: n }, (_, i) => `m${i + 1}`);
const lowV = (ids: string[]) =>
  hiRule({
    id: 'lv',
    category: 'power_quality',
    deviceIds: ids,
    levels: { lo: { setpoint: 207, priority: 'high' } },
    nominal: 230,
    unit: 'V',
  });

function dropAll(e: AlarmEngineCore, ids: string[], t: number): EngineOutput[] {
  return ids.map((id) => e.ingest([d(id, 'v_an', 230)], t));
}

describe('correlator W/Q (AD-B5)', () => {
  it('5 meters going low within W seconds make one incident with device count 5', () => {
    const ids = meters(5);
    const e = new AlarmEngineCore();
    e.setRules([lowV(ids)], T0);
    const cmds = ids.flatMap((id, i) => incidents(e.ingest([d(id, 'v_an', 198 + i)], T0 + i * S)));
    expect(cmds.map((c) => c.op)).toEqual(['open', 'attach', 'attach', 'attach', 'attach']);
    const last = cmds[4]!.incident;
    expect(last).toMatchObject({
      deviceCount: 5,
      alarmCount: 5,
      signature: 'power_quality:threshold:v_ln:lo',
      category: 'power_quality',
      maxPriority: 'high',
      endedAt: null,
    });
    expect(new Set(cmds.map((c) => c.incident.id)).size).toBe(1);
    expect(last.title).toBe('Low voltage on 5 meters (min 0.86 × nominal)');
    expect(last.alarmKeys).toHaveLength(5);
    expect(e.snapshot('lv|m3|lo')?.incidentId).toBe(last.id);
    expect(e.openIncidents()).toHaveLength(1);
  });

  it('takes incident ids from the host (stored incidents are keyed by uuid, never inc-N)', () => {
    let n = 0;
    const e = new AlarmEngineCore({}, { newIncidentId: () => `id-${++n}` });
    e.setRules([lowV(['m1'])], T0);
    const open = incidents(e.ingest([d('m1', 'v_an', 200)], T0))[0]!;
    expect(open.incident.id).toBe('id-1');
  });

  it('a pick-up later than W after the latest member opens a new incident', () => {
    const ids = meters(2);
    const e = new AlarmEngineCore();
    e.setRules([lowV(ids)], T0);
    const a = incidents(e.ingest([d('m1', 'v_an', 200)], T0))[0]!;
    const b = incidents(e.ingest([d('m2', 'v_an', 200)], T0 + 11 * S))[0]!;
    expect(b.op).toBe('open');
    expect(b.incident.id).not.toBe(a.incident.id);
  });

  it('the window slides with the latest member pick-up and W is configurable', () => {
    const ids = meters(3);
    const e = new AlarmEngineCore({ incidentWindowS: 30 });
    e.setRules([lowV(ids)], T0);
    e.ingest([d('m1', 'v_an', 200)], T0);
    const b = incidents(e.ingest([d('m2', 'v_an', 200)], T0 + 25 * S))[0]!;
    const c = incidents(e.ingest([d('m3', 'v_an', 200)], T0 + 50 * S))[0]!;
    expect([b.op, c.op]).toEqual(['attach', 'attach']);
    expect(c.incident.deviceCount).toBe(3);
  });

  it('closes after Q quiet seconds once every member is inactive', () => {
    const ids = meters(2);
    const e = new AlarmEngineCore({ incidentQuietS: 60 });
    e.setRules([lowV(ids)], T0);
    e.ingest([d('m1', 'v_an', 200), d('m2', 'v_an', 200)], T0);
    dropAll(e, ids, T0 + 10 * S);
    expect(incidents(e.tick(T0 + 69 * S))).toEqual([]);
    const closed = incidents(e.tick(T0 + 70 * S));
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ op: 'close', incident: { endedAt: T0 + 10 * S } });
    expect(e.openIncidents()).toEqual([]);
  });

  it('stays open while any member is still active', () => {
    const ids = meters(2);
    const e = new AlarmEngineCore({ incidentQuietS: 5 });
    e.setRules([lowV(ids)], T0);
    e.ingest([d('m1', 'v_an', 200), d('m2', 'v_an', 200)], T0);
    e.ingest([d('m1', 'v_an', 230)], T0 + S);
    expect(incidents(e.tick(T0 + 100 * S))).toEqual([]);
    e.ingest([d('m2', 'v_an', 230)], T0 + 101 * S);
    expect(incidents(e.tick(T0 + 107 * S))).toHaveLength(1);
  });

  it('a re-pick-up of a member inside the quiet period keeps the incident open', () => {
    const ids = meters(1);
    const e = new AlarmEngineCore({ incidentQuietS: 60, incidentWindowS: 10 });
    e.setRules([lowV(ids)], T0);
    const a = incidents(e.ingest([d('m1', 'v_an', 200)], T0))[0]!;
    e.ingest([d('m1', 'v_an', 230)], T0 + 2 * S);
    const b = incidents(e.ingest([d('m1', 'v_an', 200)], T0 + 5 * S))[0]!;
    expect(b.op).toBe('attach');
    expect(b.incident.id).toBe(a.incident.id);
    expect(b.incident).toMatchObject({ deviceCount: 1, alarmCount: 2 });
  });

  it('different signatures and sites do not mix; single alarms still make incidents', () => {
    const e = new AlarmEngineCore();
    const hi = hiRule({
      id: 'hv',
      deviceIds: ['m1'],
      levels: { hi: { setpoint: 253, priority: 'medium' } },
      nominal: 230,
    });
    const other = { ...lowV(['m2']), id: 'lv2', siteId: 's2' };
    e.setRules([lowV(['m1']), hi, other], T0);
    const out = e.ingest([d('m1', 'v_an', 200)], T0);
    const hiOut = e.ingest([d('m1', 'v_an', 260)], T0 + S);
    const s2 = e.ingest([d('m2', 'v_an', 200)], T0 + S);
    const a = incidents(out)[0]!;
    const b = incidents(hiOut)[0]!;
    const c = incidents(s2)[0]!;
    expect(a.incident.deviceCount).toBe(1);
    expect(a.incident.title).toBe('Low voltage on 1 meter (min 0.87 × nominal)');
    expect(new Set([a.incident.id, b.incident.id, c.incident.id]).size).toBe(3);
    expect(b.incident.signature).toBe('power_quality:threshold:v_ln:hi');
  });

  it('the incident keeps the highest priority among its members', () => {
    const e = new AlarmEngineCore();
    const r = hiRule({
      id: 'lv',
      deviceIds: ['m1', 'm2'],
      levels: { lo: { setpoint: 207, priority: 'low' }, lolo: { setpoint: 190, priority: 'high' } },
    });
    e.setRules([r], T0);
    e.ingest([d('m1', 'v_an', 200)], T0);
    const o = incidents(e.ingest([d('m2', 'v_an', 150)], T0 + S));
    // m2 crosses lo and lolo: two pick-ups, same signature family but different levels share `lo`
    expect(o.at(-1)?.incident.maxPriority).toBe('high');
  });
});

describe('incident signature and titles', () => {
  it('signature is category:ruleType:family:direction', () => {
    expect(incidentSignature('power_quality', 'threshold', 'v_ln', 'lo')).toBe(
      'power_quality:threshold:v_ln:lo',
    );
    expect(incidentSignature('system_health', 'comm_loss', '', '')).toBe('system_health:comm_loss');
  });
  it('titles read naturally', () => {
    const base = { family: '', dir: '' as const, extreme: null };
    expect(incidentTitle({ ...base, ruleType: 'comm_loss', ruleName: 'x', deviceCount: 3 })).toBe(
      'Communication lost on 3 meters',
    );
    expect(
      incidentTitle({
        ruleType: 'threshold',
        ruleName: 'x',
        family: 'v_ln',
        dir: 'hi',
        deviceCount: 6,
        extreme: 260,
        unit: 'V',
      }),
    ).toBe('High voltage on 6 meters (max 260 V)');
    expect(incidentTitle({ ...base, ruleType: 'pf_min', ruleName: 'x', deviceCount: 1 })).toBe(
      'Low power factor on 1 meter',
    );
  });
  it('Correlator can be used directly', () => {
    const c = new Correlator(10, 60);
    const p = {
      memberId: 'a#1',
      alarmKey: 'a',
      siteId: 's',
      deviceId: 'm1',
      category: 'system_health' as const,
      ruleType: 'comm_loss' as const,
      ruleName: 'Comm',
      family: '',
      dir: '' as const,
      priority: 'high' as const,
      extreme: null,
      now: 0,
    };
    expect(c.pickup(p).opened).toBe(true);
    expect(
      c.pickup({ ...p, memberId: 'b#1', alarmKey: 'b', deviceId: 'm2', now: 5000 }).opened,
    ).toBe(false);
    expect(c.openIncidents()[0]).toMatchObject({ deviceCount: 2 });
  });
});
