import { ALARM_CATEGORIES } from '@qtech-ems/contracts';
import { ALARM_DB_CATEGORIES } from '../app-db/alarm.repositories';
import { recordToDto, recordToW5, snapshotToDto } from './alarm-mapper';
import { NO_REFS } from './device-refs';
import {
  baseRuleId,
  dbDirection,
  dbLevel,
  dbPhase,
  engineDirection,
  engineLevel,
  engineRuleId,
  isSystemRuleId,
  systemRuleUuid,
} from './engine-map';
import { SYSTEM_RULE_IDS } from './engine/system-rules';
import { docToEngineRule, legacyToEngineRules, parseRuleDoc } from './rule-mapper';

describe('engine-map', () => {
  it('maps levels both ways, including the demand names', () => {
    expect(dbLevel('threshold', 'on')).toBe('');
    expect(dbLevel('threshold', 'hihi')).toBe('hihi');
    expect(dbLevel('demand_mdi', 'warn')).toBe('hi');
    expect(dbLevel('demand_mdi', 'high')).toBe('hihi');
    for (const [t, l] of [
      ['threshold', 'lo'],
      ['threshold', 'on'],
      ['demand_mdi', 'warn'],
      ['demand_mdi', 'high'],
    ] as const) {
      expect(engineLevel(t, dbLevel(t, l))).toBe(l);
    }
  });
  it('maps directions and phases', () => {
    expect(dbDirection('none')).toBe('lost');
    expect(engineDirection('lost')).toBe('none');
    expect(engineDirection(dbDirection('high'))).toBe('high');
    expect(dbPhase('L2')).toBe('L2');
    expect(dbPhase('N')).toBeNull();
    expect(dbPhase('avg')).toBeNull();
  });
  it('derives stable, distinct, valid uuids for the built-in rules', () => {
    const ids = Object.values(SYSTEM_RULE_IDS).map(systemRuleUuid);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(systemRuleUuid('sys.comm_lost')).toBe(systemRuleUuid('sys.comm_lost'));
    expect(isSystemRuleId('sys.stale')).toBe(true);
    expect(isSystemRuleId('11111111-1111-4111-8111-111111111111')).toBe(false);
  });
  it('splits and joins engine rule groups', () => {
    expect(engineRuleId('abc', 0)).toBe('abc');
    expect(engineRuleId('abc', 2)).toBe('abc~2');
    expect(baseRuleId('abc~2')).toBe('abc');
    expect(baseRuleId('abc')).toBe('abc');
  });
  it('uses the contracts category list for the DB constant (one list)', () => {
    expect(ALARM_DB_CATEGORIES).toBe(ALARM_CATEGORIES);
  });
});

describe('rule-mapper', () => {
  const w5 = (over = {}) => ({
    id: 'r1',
    siteId: 's1',
    kind: 'voltage_ln' as const,
    enabled: true,
    priority: 'high' as const,
    params: {},
    raiseDelayS: 5,
    clearDelayS: 10,
    ...over,
  });
  it('splits a W5 rule by the template references of its meters', () => {
    const refs = (id: string) => (id === 'c' ? { ...NO_REFS, nominalV: 120, tolPct: 5 } : NO_REFS);
    const rules = legacyToEngineRules(w5(), ['a', 'b', 'c'], refs);
    expect(rules.map((r) => [r.id, r.deviceIds])).toEqual([
      ['r1', ['a', 'b']],
      ['r1~1', ['c']],
    ]);
    const second = rules[1]!;
    expect(second.type === 'threshold' && second.levels.lo?.setpoint).toBeCloseTo(114);
  });
  it('keeps comm loss and demand in one rule and survives a rule without meters', () => {
    expect(legacyToEngineRules(w5({ kind: 'comm_loss' }), ['a', 'b'], () => NO_REFS)).toHaveLength(
      1,
    );
    const none = legacyToEngineRules(w5(), [], () => NO_REFS);
    expect(none).toHaveLength(1);
    expect(none[0]!.deviceIds).toEqual([]);
  });
  it('maps a rule document to an engine rule', () => {
    const parsed = parseRuleDoc({
      schemaVersion: 1,
      type: 'threshold',
      name: 'Hi',
      priority: 'info',
      tagKey: 'v_an',
      levels: { hi: { setpoint: 250, priority: 'info' } },
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const r = docToEngineRule(
      { id: 'x', siteId: 's1', enabled: false, priority: 'info', category: 'asset' },
      parsed.doc,
      ['a'],
    );
    expect(r).toMatchObject({
      id: 'x',
      type: 'threshold',
      enabled: false,
      priority: 'info',
      category: 'asset',
      deviceIds: ['a'],
    });
  });
  it('rejects documents that no longer match the schema', () => {
    expect(parseRuleDoc({ type: 'threshold' }).ok).toBe(false);
    expect(parseRuleDoc({ type: 'nope' }).ok).toBe(false);
  });
});

describe('alarm-mapper', () => {
  const names = {
    deviceName: (id: string) => `Name ${id}`,
    nodePath: (id: string) => `Site / ${id}`,
    knownDevice: (id: string) => id !== 'rule-x',
  };
  const row = (over = {}) =>
    ({
      id: 'a1',
      siteId: 's1',
      ruleId: 'r1',
      ruleRevision: 2,
      kind: 'threshold',
      level: 'hi',
      category: 'power_quality',
      deviceId: 'm1',
      tagKey: 'v_an',
      priority: 'info',
      state: 'cleared',
      ackState: 'rtn_unacked',
      startedAt: new Date('2026-12-04T08:00:00.123Z'),
      lastPickupAt: new Date('2026-12-04T08:00:00.123Z'),
      lastPickupKey: '2026-12-04T08:00:00.123456Z',
      clearedAt: new Date('2026-12-04T08:01:30Z'),
      lastValue: 99,
      setpoint: 100,
      unit: 'V',
      direction: 'high',
      detail: { ruleName: 'Hi volts', nominal: 100 },
      extremeValue: 120,
      extremeAt: null,
      extremePhase: 'L2',
      acknowledgedAt: null,
      acknowledgedBy: null,
      ackNote: null,
      shelvedUntil: null,
      shelvedBy: null,
      shelveNote: null,
      suppressed: false,
      incidentId: null,
      chattering: false,
      revision: 4,
      ...over,
    }) as never;
  it('maps a stored row to the v2 DTO with ISO strings, info priority and revision', () => {
    const d = recordToDto(row(), names, { occurrences: 3, highlighted: true });
    expect(d).toMatchObject({
      id: 'a1',
      priority: 'info',
      level: 'hi',
      ruleName: 'Hi volts',
      ackState: 'rtn_unacked',
      startedAt: '2026-12-04T08:00:00.123Z',
      clearedAt: '2026-12-04T08:01:30.000Z',
      durationS: 89.9,
      peakValue: 120,
      extremeValue: 120,
      magnitudePct: 120,
      occurrences: 3,
      highlighted: true,
      deviceName: 'Name m1',
      nodePath: 'Site / m1',
      revision: 4,
    });
  });
  it('shows no device for the source id of a system alarm', () => {
    const d = recordToDto(row({ kind: 'system', deviceId: 'rule-x' }), names, {
      occurrences: 1,
      highlighted: false,
    });
    expect(d).toMatchObject({ deviceId: null, deviceName: null, nodePath: null });
  });
  it('keeps the W5 shape for the v1 screens', () => {
    const w = recordToW5(row({ priority: 'high' }));
    expect(w).toMatchObject({ priority: 'high', peakValue: 120, threshold: 100 });
    expect(w).not.toHaveProperty('level');
  });
  it('maps an engine snapshot (epoch ms) to the DTO with a null revision', () => {
    const T = Date.UTC(2026, 11, 4, 8, 0, 0);
    const d = snapshotToDto(
      {
        key: 'r1|m1|hi',
        ruleId: 'r1',
        ruleName: 'Hi volts',
        ruleType: 'threshold',
        siteId: 's1',
        deviceId: 'm1',
        level: 'hi',
        category: 'power_quality',
        state: 'active_unacked',
        episode: 1,
        occurrences: 2,
        startedAt: T,
        lastPickupAt: T + 5000,
        clearedAt: null,
        priority: 'high',
        setpoint: 100,
        lastValue: 130,
        tagKey: 'v_an',
        direction: 'high',
        extremeValue: 130,
        extremePhase: 'L1',
        extremeAt: T,
        shelvedUntil: null,
        suppressed: false,
        chattering: false,
        incidentId: null,
        highlighted: false,
      } as never,
      { id: 'a1', dbRuleId: 'r1', kind: 'threshold', unit: 'V', ack: null },
      names,
      true,
    );
    expect(d).toMatchObject({
      id: 'a1',
      state: 'active',
      startedAt: '2026-12-04T08:00:00.000Z',
      lastPickupAt: '2026-12-04T08:00:05.000Z',
      clearedAt: null,
      revision: null,
      highlighted: true,
      occurrences: 2,
      level: 'hi',
      extremePhase: 'L1',
      acknowledgedAt: null,
    });
  });
});

describe('shelved and suppressed pick-ups', () => {
  it('carry shelvedUntil and suppressed so the UI can gate sound', () => {
    const T = Date.UTC(2026, 11, 4, 8, 0, 0);
    const d = snapshotToDto(
      {
        key: 'r|m|hi',
        ruleId: 'r',
        ruleName: 'R',
        ruleType: 'threshold',
        siteId: 's1',
        deviceId: 'm',
        level: 'hi',
        category: 'power_quality',
        state: 'active_unacked',
        episode: 1,
        occurrences: 1,
        startedAt: T,
        lastPickupAt: T,
        clearedAt: null,
        priority: 'high',
        setpoint: 1,
        lastValue: 2,
        tagKey: 'v',
        direction: 'high',
        extremeValue: 2,
        extremePhase: null,
        extremeAt: T,
        shelvedUntil: T + 3_600_000,
        suppressed: true,
        chattering: false,
        incidentId: null,
        highlighted: false,
      } as never,
      { id: 'a', dbRuleId: null, kind: 'threshold', unit: '', ack: null },
      { deviceName: () => null, nodePath: () => null, knownDevice: () => true },
      true,
    );
    expect(d.shelvedUntil).toBe('2026-12-04T09:00:00.000Z');
    expect(d.suppressed).toBe(true);
  });
});
