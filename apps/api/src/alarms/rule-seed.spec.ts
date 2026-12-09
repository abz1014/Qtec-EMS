/* eslint-disable @typescript-eslint/no-explicit-any -- partial in-memory records */
import { DuplicateError, type AlarmRuleRecord } from '../app-db/alarm.repositories';
import { ensureSeeded, SEEDED_KEY } from './rule-seed';

const T = new Date('2026-12-01T10:00:00.000Z');

function rec(over: Partial<AlarmRuleRecord>): AlarmRuleRecord {
  return {
    id: 'r1',
    siteId: 's1',
    name: '',
    kind: 'demand_mdi',
    category: 'energy',
    enabled: true,
    priority: 'medium',
    scopeNodeId: null,
    params: { pct: 85 },
    raiseDelayS: 5,
    clearDelayS: 30,
    doc: null,
    legacy: true,
    isSystemOverride: false,
    revision: 1,
    createdBy: null,
    createdAt: T,
    updatedAt: T,
    deletedAt: null,
    ...over,
  } as AlarmRuleRecord;
}

/** In-memory rule store: list() returns what is live (the real repository leaves soft-deleted rows out). */
function rig(existing: AlarmRuleRecord[]) {
  const live = [...existing];
  const created: any[] = [];
  const marker: Record<string, unknown> = {};
  const rules: any = {
    list: async () => live.filter((r) => !r.deletedAt),
    create: async (input: any) => {
      if (input.doc === null && live.some((r) => r.kind === input.kind && r.doc === null)) {
        throw new DuplicateError();
      }
      created.push(input);
      live.push(rec({ ...input, doc: input.doc, legacy: input.doc === null }));
      return live.at(-1);
    },
  };
  const settings: any = {
    get: async (_s: string, k: string) => marker[k] ?? null,
    put: async (_s: string, k: string, v: unknown) => {
      marker[k] = v;
    },
  };
  return { rules, settings, created, marker };
}

const demandDocs = (created: any[]) => created.filter((c) => c.kind === 'demand_mdi' && c.doc);

describe('ensureSeeded and an existing demand rule', () => {
  it('adds the document demand rule to an empty unseeded site, and writes the marker', async () => {
    const r = rig([]);
    await ensureSeeded('s1', r.rules, r.settings);
    expect(demandDocs(r.created)).toHaveLength(1);
    expect(r.marker[SEEDED_KEY]).toEqual({ v: 1 });
  });

  it('adds no demand document when the unseeded site already has a live W5 demand row (marker still written)', async () => {
    const r = rig([rec({ id: 'w5' })]);
    await ensureSeeded('s1', r.rules, r.settings);
    expect(demandDocs(r.created)).toHaveLength(0);
    expect(r.marker[SEEDED_KEY]).toEqual({ v: 1 });
    // the other default rules are still seeded
    expect(r.created.length).toBeGreaterThan(0);
  });

  it('adds no demand document when the site already has a live document demand rule', async () => {
    const r = rig([rec({ id: 'd1', doc: { type: 'demand_mdi' } as any, legacy: false })]);
    await ensureSeeded('s1', r.rules, r.settings);
    expect(demandDocs(r.created)).toHaveLength(0);
  });

  it('a soft-deleted demand row does not count', async () => {
    const r = rig([rec({ id: 'old', deletedAt: T })]);
    await ensureSeeded('s1', r.rules, r.settings);
    expect(demandDocs(r.created)).toHaveLength(1);
  });

  it('does nothing when the marker is set', async () => {
    const r = rig([]);
    r.marker[SEEDED_KEY] = { v: 1 };
    await ensureSeeded('s1', r.rules, r.settings);
    expect(r.created).toHaveLength(0);
  });
});
