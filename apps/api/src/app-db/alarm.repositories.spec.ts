import {
  SqlDialect,
  alarmOrderBy,
  buildAlarmWhere,
  clampLimit,
  countsSql,
  deriveAckState,
  likeEscape,
  priorityFromRank,
  synthesizeLegacyDoc,
} from './alarm.repositories';

const PG: SqlDialect = {
  ph: (n) => `$${n}`,
  tbl: (n) => n,
  falseLit: 'false',
  timeCol: 'time',
  text: (v) => v,
  float: (v) => v,
  inList: (col, values, add) => `${col} = ANY(${add([...values])})`,
  tsKey: (e) => `key(${e})`,
  tsParam: (ph) => `${ph}::timestamptz`,
};
const NOW = new Date('2026-12-03T12:00:00.000Z');

type View = 'active' | 'unacked' | 'recent' | 'system_health' | 'all';

describe('alarm repository helpers', () => {
  it('derives the ISA-18.2-lite state', () => {
    const d = new Date();
    expect(deriveAckState('active', null)).toBe('active_unacked');
    expect(deriveAckState('active', d)).toBe('active_acked');
    expect(deriveAckState('cleared', null)).toBe('rtn_unacked');
    expect(deriveAckState('cleared', d)).toBe('normal');
  });

  it('clamps the page size and maps priority ranks', () => {
    expect(clampLimit(undefined)).toBe(25);
    expect(clampLimit(0)).toBe(1);
    expect(clampLimit(5000)).toBe(1000);
    expect(priorityFromRank(3)).toBe('high');
    expect(priorityFromRank(null)).toBe('info');
    expect(priorityFromRank(2)).toBe('medium');
  });

  it('escapes LIKE wildcards', () => {
    expect(likeEscape('50%_[a]\\')).toBe('50\\%\\_\\[a]\\\\');
  });

  it('synthesises the doc of a W5 row from its params', () => {
    const doc = synthesizeLegacyDoc({
      id: 'r1',
      siteId: 's1',
      name: '',
      kind: 'frequency',
      category: 'power_quality',
      enabled: true,
      priority: 'low',
      scopeNodeId: null,
      params: { nominalHz: 50 },
      raiseDelayS: 5,
      clearDelayS: 10,
    });
    expect(doc).toMatchObject({
      legacy: true,
      type: 'frequency',
      name: 'Frequency',
      scope: { kind: 'all' },
      delayOnS: 5,
      delayOffS: 10,
      params: { nominalHz: 50 },
    });
  });

  it('builds the view filters of AD-B3', () => {
    const w = (view: View, shelved?: 'include' | 'only') =>
      buildAlarmWhere(PG, 's1', { view, shelved }, NOW).where.join(' AND ');
    expect(w('active')).toContain(`a.state = 'active'`);
    expect(w('active')).toContain('a.suppressed = false');
    expect(w('active')).toContain('a.shelved_until IS NULL OR a.shelved_until <= $2');
    expect(w('unacked')).toContain('a.acknowledged_at IS NULL');
    expect(w('system_health')).toContain(`a.category = 'system_health'`);
    expect(w('all')).not.toContain('suppressed');
    expect(w('active', 'include')).not.toContain('shelved_until');
    expect(w('active', 'only')).toContain('a.shelved_until > $2');
    const recent = buildAlarmWhere(PG, 's1', { view: 'recent' }, NOW);
    expect(recent.params.at(-1)).toEqual(new Date(NOW.getTime() - 24 * 3600 * 1000));
  });

  it('binds every filter value (nothing is inlined) and joins the rule only for free text', () => {
    const r = buildAlarmWhere(
      PG,
      's1',
      {
        view: 'all',
        priority: ['high'],
        deviceIds: ["x' OR 1=1 --"],
        q: 'a%b',
        after: { lastPickupAt: NOW, id: 'i' },
      },
      NOW,
    );
    expect(r.where.join(' ')).not.toContain('1=1');
    expect(r.joinRule).toBe(true);
    expect(r.params).toContain('%a\\%b%');
    expect(buildAlarmWhere(PG, 's1', { view: 'all' }, NOW).joinRule).toBe(false);
    expect(buildAlarmWhere(PG, 's1', { view: 'all', deviceIds: [] }, NOW).where).toContain('1 = 0');
  });

  it('started range: bounds and order on started_at, keyset on (started_at, id), values bound', () => {
    const from = new Date('2026-12-01T00:00:00Z');
    const to = new Date('2026-12-02T00:00:00Z');
    const f = { view: 'all' as const, startedFrom: from, startedTo: to };
    const r = buildAlarmWhere(PG, 's1', f, NOW);
    const sql = r.where.join(' AND ');
    expect(sql).toContain('a.started_at >= ');
    expect(sql).toContain('a.started_at < ');
    expect(r.params).toEqual(expect.arrayContaining([from, to]));
    expect(alarmOrderBy(f)).toBe('a.started_at DESC, a.id DESC');
    expect(alarmOrderBy({ view: 'all' })).toBe(
      'COALESCE(a.last_pickup_at, a.started_at) DESC, a.id DESC',
    );
    const next = buildAlarmWhere(
      PG,
      's1',
      { ...f, after: { lastPickupAt: NOW, startedKey: '2026-12-01T10:00:00.000001Z', id: 'i' } },
      NOW,
    );
    const w = next.where.join(' AND ');
    expect(w).toContain('a.started_at <= $');
    expect(w).toContain('a.started_at = $');
    expect(w).not.toContain('last_pickup_at) <');
    expect(next.params).toContain('2026-12-01T10:00:00.000001Z');
    expect(() =>
      buildAlarmWhere(PG, 's1', { ...f, after: { lastPickupAt: NOW, id: 'i' } }, NOW),
    ).toThrow(/startedKey/);
  });

  it('counts with the shelved and suppressed exclusions', () => {
    const sql = countsSql(PG);
    expect(sql).toContain('a.suppressed = false');
    expect(sql).toContain('a.shelved_until <= $2');
    expect(sql).toContain('a.site_id = $1');
  });
});
