import { readFileSync } from 'node:fs';
import { join } from 'node:path';
/* eslint-disable @typescript-eslint/no-explicit-any -- partial in-memory records */
import { AlarmRuleDocSchema, DEFAULT_DEMAND_RULE_DOC } from '@qtech-ems/contracts';
import { BadRequestException } from '@nestjs/common';
import {
  DuplicateError,
  synthesizeLegacyDoc,
  type AlarmRuleRecord,
} from '../app-db/alarm.repositories';
import type { W5Plan } from '../app-db/w5-retire.repositories';
import { NO_REFS } from './device-refs';
import { MDI_DEFAULTS } from './engine/evaluate-mdi';
import { AlarmRulesService } from './alarm-rules.service';
import { ensureSeeded, seededDemandRuleId } from './rule-seed';
import { docToEngineRule, legacyToEngineRules } from './rule-mapper';
import { buildW5DemandDoc, planW5Demand, retireW5Demand, revertW5Demand } from './w5-demand-retire';

const T = new Date('2026-12-01T10:00:00.000Z');
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

/** A live W5 demand row as the repository reads it (doc synthesised, legacy true). */
function w5(over: Partial<AlarmRuleRecord> = {}): AlarmRuleRecord {
  const base = {
    id: uuid(),
    siteId: 's1',
    name: '',
    kind: 'demand_mdi' as const,
    category: 'energy' as const,
    enabled: true,
    priority: 'medium' as const,
    scopeNodeId: null,
    params: { pct: null } as Record<string, number | null>,
    raiseDelayS: 5,
    clearDelayS: 30,
    ...over,
  };
  return {
    ...base,
    doc: synthesizeLegacyDoc(base),
    legacy: true,
    isSystemOverride: false,
    revision: 1,
    createdBy: null,
    createdAt: T,
    updatedAt: T,
    deletedAt: null,
  };
}

/** A live document demand rule. */
function docRule(
  over: Partial<AlarmRuleRecord> = {},
  docOver: Record<string, unknown> = {},
): AlarmRuleRecord {
  const id = over.id ?? uuid();
  const enabled = over.enabled ?? true;
  return {
    id,
    siteId: 's1',
    name: 'Site demand',
    kind: 'demand_mdi',
    category: 'energy',
    enabled,
    priority: 'high',
    scopeNodeId: null,
    params: {},
    raiseDelayS: 0,
    clearDelayS: 0,
    legacy: false,
    isSystemOverride: false,
    revision: 4,
    createdBy: 'eng',
    createdAt: T,
    updatedAt: T,
    deletedAt: null,
    doc: {
      schemaVersion: 1,
      id,
      siteId: 's1',
      type: 'demand_mdi',
      name: 'Site demand',
      enabled,
      category: 'energy',
      priority: 'high',
      scope: { kind: 'all' },
      delayOnS: 0,
      delayOffS: 0,
      ...docOver,
    },
    ...over,
  };
}

const plan = (w: AlarmRuleRecord, docs: AlarmRuleRecord[] = []): W5Plan =>
  planW5Demand({ siteId: 's1', w5: w, docRules: docs });
const ok = (p: W5Plan) => {
  if (!p.ok) throw new Error(p.error);
  return p;
};

describe('buildW5DemandDoc', () => {
  it('builds the synthesizeLegacyDoc shape without legacy and params, and parses with the strict schema', () => {
    for (const [pct, name] of [
      [null, ''],
      [85, ''],
      [85, 'Main demand'],
    ] as const) {
      const rec = w5({ params: { pct }, name });
      const b = buildW5DemandDoc(rec);
      expect(b.ok).toBe(true);
      if (!b.ok) continue;
      expect(AlarmRuleDocSchema.safeParse(b.doc).success).toBe(true);
      expect(b.doc).toEqual({
        schemaVersion: 1,
        id: rec.id,
        siteId: 's1',
        type: 'demand_mdi',
        name: name === '' ? 'Demand vs contract MDI' : name,
        enabled: true,
        category: 'energy',
        priority: 'medium',
        scope: { kind: 'all' },
        delayOnS: 5,
        delayOffS: 30,
        ...(pct === null ? {} : { warnPct: pct }),
      });
      expect(b.doc).not.toHaveProperty('legacy');
      expect(b.doc).not.toHaveProperty('params');
      expect(b.doc).not.toHaveProperty('highPct');
    }
  });

  it('clamps the delays to 0..3600 and keeps a node scope', () => {
    const b = buildW5DemandDoc(w5({ raiseDelayS: 99999, clearDelayS: 0, scopeNodeId: 'n1' }));
    expect(b.ok && b.doc).toMatchObject({
      delayOnS: 3600,
      delayOffS: 0,
      scope: { kind: 'node', id: 'n1', includeDescendants: true },
    });
  });

  it('refuses a setpoint outside 1..1000 instead of silently making it 90', () => {
    const b = buildW5DemandDoc(w5({ params: { pct: 0.5 } }));
    expect(b.ok).toBe(false);
    expect(plan(w5({ params: { pct: 5000 } })).ok).toBe(false);
  });

  it('a document the schema refuses (bad priority) fails the site', () => {
    const p = plan(w5({ priority: 'urgent' as never }));
    expect(p.ok).toBe(false);
  });
});

describe('docToEngineRule of the converted rule equals legacyToEngineRules of the W5 rule (parity)', () => {
  it.each([
    ['pct null', null, ''],
    ['pct 85', 85, ''],
    ['name empty, pct 120', 120, ''],
  ])('%s', (_label, pct, name) => {
    const rec = w5({ params: { pct }, name, enabled: pct !== 120 });
    const p = ok(plan(rec));
    expect(p.action).toBe('converted');
    if (p.action !== 'converted') return;
    const converted: AlarmRuleRecord = {
      ...rec,
      name: p.name,
      enabled: p.enabled,
      legacy: false,
      doc: p.doc,
      revision: rec.revision + 1,
    };
    const parsed = AlarmRuleDocSchema.parse(converted.doc);
    const fromDoc = docToEngineRule(converted, parsed, ['m1']);
    const fromW5 = legacyToEngineRules(
      { ...rec, kind: 'demand_mdi', category: rec.category },
      ['m1'],
      () => NO_REFS,
    )[0]!;
    // an empty W5 setpoint is the engine default (90) in the document: compare what the evaluator uses
    expect((fromDoc as any).warnPct ?? MDI_DEFAULTS.warnPct).toBe((fromW5 as any).warnPct);
    for (const k of [
      'delayOnS',
      'delayOffS',
      'priority',
      'enabled',
      'deviceIds',
      'type',
      'name',
    ] as const) {
      expect((fromDoc as any)[k]).toEqual((fromW5 as any)[k]);
    }
    expect(fromDoc.id).toBe(fromW5.id);
    expect((fromDoc as any).highPct).toBeUndefined();
  });
});

describe('planW5Demand: the effective-setpoint rule', () => {
  it('converts in place when no document demand rule covers the scope', () => {
    const rec = w5({ params: { pct: 85 } });
    const p = ok(plan(rec));
    expect(p).toMatchObject({ action: 'converted', enabled: true, name: 'Demand vs contract MDI' });
    expect(p.detail).toMatchObject({ case: 'converted', after: { revision: 2, warnPct: 85 } });
    // a document of another scope is not a target
    const other = ok(
      plan(rec, [docRule({ scopeNodeId: 'n9' }, { scope: { kind: 'node', id: 'n9' } })]),
    );
    expect(other.action).toBe('converted');
  });

  it('keeps the enabled column equal to the document and a disabled W5 rule disabled', () => {
    const p = ok(plan(w5({ enabled: false, params: { pct: 80 } })));
    expect(p).toMatchObject({ action: 'converted', enabled: false });
    expect((p as any).doc.enabled).toBe(false);
  });

  it('1a: document disabled, W5 enabled: the document is enabled to carry the W5 setpoint (85)', () => {
    const t = docRule({ enabled: false }, { warnPct: 99 });
    const p = ok(plan(w5({ params: { pct: 85 } }), [t]));
    expect(p).toMatchObject({ action: 'merged', targetId: t.id, enabled: true });
    expect((p as any).doc).toMatchObject({ enabled: true, warnPct: 85 });
    expect(p.detail).toMatchObject({ case: 'merged_w5_only' });
  });

  it('1a with an empty W5 setpoint carries 90', () => {
    const t = docRule({ enabled: false });
    const p = ok(plan(w5({ params: { pct: null } }), [t]));
    expect((p as any).doc).toMatchObject({ enabled: true, warnPct: 90 });
  });

  it('1b: W5 disabled, document enabled: the document keeps its own setpoint and stays enabled', () => {
    const t = docRule({ enabled: true }, { warnPct: 95 });
    const p = ok(plan(w5({ enabled: false, params: { pct: 50 } }), [t]));
    expect(p).toMatchObject({ action: 'merged', enabled: true });
    expect((p as any).doc).toMatchObject({ enabled: true, warnPct: 95 });
    expect(p.detail).toMatchObject({ case: 'merged_doc_only' });
  });

  it('2: both enabled: the lower setpoint wins (85 and 95 give 85, in either direction)', () => {
    const t = docRule({ enabled: true }, { warnPct: 95 });
    const a = ok(plan(w5({ params: { pct: 85 } }), [t]));
    expect((a as any).doc).toMatchObject({ enabled: true, warnPct: 85 });
    const t2 = docRule({ enabled: true }, { warnPct: 85 });
    const b = ok(plan(w5({ params: { pct: 95 } }), [t2]));
    expect((b as any).doc).toMatchObject({ enabled: true, warnPct: 85 });
    // a document without a setpoint counts as 90
    const t3 = docRule({ enabled: true });
    const c = ok(plan(w5({ params: { pct: 95 } }), [t3]));
    expect((c as any).doc.warnPct).toBeUndefined();
    expect(a.detail).toMatchObject({ case: 'merged_both' });
  });

  it('3: neither enabled: the document is left as it is (no write) and stays disabled', () => {
    const t = docRule({ enabled: false }, { warnPct: 99 });
    const p = ok(plan(w5({ enabled: false, params: { pct: 70 } }), [t]));
    expect(p).toMatchObject({ action: 'merged', targetId: t.id, doc: null, enabled: false });
    expect(p.detail).toMatchObject({ case: 'merged_neither', after: { revision: 4 } });
  });

  it('4: two site documents: the first by (created_at, id) is the target, the other is named in the audit', () => {
    const a = docRule({ enabled: true });
    const b = docRule({ enabled: true });
    const p = ok(plan(w5({ params: { pct: 80 } }), [a, b]));
    expect(p).toMatchObject({ action: 'merged', targetId: a.id });
    expect(p.detail).toMatchObject({ otherDocumentRules: [b.id] });
  });

  it('an invalid document is not a target', () => {
    const bad = docRule({}, { warnPct: 'x' });
    const p = ok(plan(w5(), [bad]));
    expect(p.action).toBe('converted');
  });

  it('never adds highPct and never writes a document the schema refuses', () => {
    for (const t of [docRule({ enabled: false }), docRule({ enabled: true }, { warnPct: 99 })]) {
      const p = ok(plan(w5({ params: { pct: 60 } }), [t]));
      const doc = (p as any).doc as Record<string, unknown>;
      expect(doc).not.toHaveProperty('highPct');
      expect(AlarmRuleDocSchema.safeParse(doc).success).toBe(true);
    }
  });

  it('no wording says that a disabled rule is switched on, except 1a which carries an enabled W5 setpoint', () => {
    // the header of the converter states the rule; guard against the old sentence coming back
    const src = readFileSync(join(__dirname, 'w5-demand-retire.ts'), 'utf8');
    expect(src).not.toMatch(/disabled rule is (never )?switched/i);
    expect(src).toMatch(/No alarm that was off becomes active/);
  });
});

describe('retireW5Demand and revertW5Demand', () => {
  it('runs the planner for every pending site and counts the results; a failed site is reported', async () => {
    const calls: string[] = [];
    const repo = {
      listPendingSites: async () => ['a', 'b'],
      convertSite: async (siteId: string, planner: (i: any) => W5Plan) => {
        calls.push(siteId);
        const p = planner({
          siteId,
          w5: w5({ siteId, params: { pct: siteId === 'b' ? 0.2 : 80 } }),
          docRules: [],
        });
        return p.ok
          ? { siteId, ok: true, rules: [{ w5RuleId: 'x', action: p.action, ruleId: 'x' }] }
          : { siteId, ok: false, error: p.error, rules: [] };
      },
      revertSetpoints: jest.fn(),
      listBackup: jest.fn(),
    } as any;
    const r = await retireW5Demand(repo, { actorName: 'cli:t' });
    expect(calls).toEqual(['a', 'b']);
    expect(r).toMatchObject({ converted: 1, merged: 0, failed: 1 });
    expect(r.sites[1]!.error).toMatch(/outside 1 to 1000/);
  });

  it('revert copies the current warnPct into the backup params, null when the document has none', async () => {
    const out: any[] = [];
    const repo = {
      revertSetpoints: async (fn: (r: any, p: any) => any) => {
        out.push(fn({ doc: { warnPct: 77 } }, { pct: 85 }));
        out.push(fn({ doc: {} }, { pct: 85 }));
        return 2;
      },
    } as any;
    expect(await revertW5Demand(repo)).toBe(2);
    expect(out).toEqual([{ pct: 77 }, { pct: null }]);
  });
});

describe('after the retirement', () => {
  it('a legacy demand POST is a 400 (before any lookup)', async () => {
    const svc = new AlarmRulesService({} as any, {} as any, {} as any, {} as any, {} as any);
    await expect(
      svc.createW5({ kind: 'demand_mdi', priority: 'medium' } as never, { username: 'u' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('a new site is seeded with the four W5 rules and one valid document demand rule', async () => {
    const created: any[] = [];
    const rules = {
      list: jest.fn(async () => []),
      create: jest.fn(async (r: any) => created.push(r)),
    } as any;
    const settings = { get: jest.fn(async () => null), put: jest.fn() } as any;
    await ensureSeeded('s9', rules, settings);
    expect(
      created
        .filter((r) => r.doc === null)
        .map((r) => r.kind)
        .sort(),
    ).toEqual(['comm_loss', 'frequency', 'power_factor', 'voltage_ln']);
    const demand = created.filter((r) => r.kind === 'demand_mdi');
    expect(demand).toHaveLength(1);
    expect(demand[0].doc).not.toBeNull();
    expect(demand[0].doc).toMatchObject({
      ...DEFAULT_DEMAND_RULE_DOC,
      siteId: 's9',
      id: demand[0].id,
    });
    expect(AlarmRuleDocSchema.safeParse(demand[0].doc).success).toBe(true);
    expect(demand[0].doc).not.toHaveProperty('highPct');
  });

  it('two seeders at the same time create exactly one demand rule (same id, duplicate ignored)', async () => {
    const stored = new Map<string, any>();
    const rules = {
      list: jest.fn(async () => []),
      create: jest.fn(async (r: any) => {
        await new Promise((res) => setImmediate(res));
        if (stored.has(r.id)) throw new DuplicateError('alarm rule exists');
        stored.set(r.id, r);
      }),
    } as any;
    const settings = { get: jest.fn(async () => null), put: jest.fn() } as any;
    await Promise.all([ensureSeeded('s9', rules, settings), ensureSeeded('s9', rules, settings)]);
    expect([...stored.values()].filter((r) => r.kind === 'demand_mdi')).toHaveLength(1);
    expect(seededDemandRuleId('s9')).toBe(seededDemandRuleId('s9'));
    expect(seededDemandRuleId('s9')).not.toBe(seededDemandRuleId('s8'));
    expect(seededDemandRuleId('s9')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});
