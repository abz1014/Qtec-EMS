import { describe, expect, it } from 'vitest';
import { AlarmRuleDocSchema } from '@qtech-ems/contracts';
import {
  EDITABLE_TYPES,
  docToForm,
  emptyForm,
  formToDoc,
  type EditableType,
  type RuleForm,
} from './ruleDocForm';

const common = {
  schemaVersion: 1,
  siteId: 'site1',
  name: 'A rule',
  enabled: true,
  priority: 'medium',
  scope: { kind: 'all' },
  delayOnS: 5,
  delayOffS: 10,
} as const;

/** One stored document per editable type, every optional field set at least once across the set. */
const DOCS: Record<EditableType, Record<string, unknown>> = {
  threshold: {
    ...common,
    id: 'r-1',
    category: 'power_quality',
    type: 'threshold',
    tagKey: 'v_an',
    phaseTagKeys: ['v_an', 'v_bn', 'v_cn'],
    levels: {
      hihi: { setpoint: 250, priority: 'high' },
      hi: { setpoint: 240, priority: 'medium' },
      lo: { setpoint: 210, priority: 'medium' },
      lolo: { setpoint: 200, priority: 'high' },
    },
    deadband: { pct: 2 },
    nominal: 230,
    unit: 'V',
    notes: 'Check the tap changer',
  },
  rate_of_change: {
    ...common,
    type: 'rate_of_change',
    scope: { kind: 'node', id: 'area-b', includeDescendants: false },
    tagKey: 'p_kw',
    delta: 50.5,
    windowS: 30,
    direction: 'rise',
    unit: 'kW',
  },
  stale: {
    ...common,
    type: 'stale',
    scope: { kind: 'devices', ids: ['mtr-10', 'mtr-11'] },
    tagKey: 'p_kw',
    maxAgeS: 120,
  },
  comm_loss: { ...common, type: 'comm_loss' },
  data_health: { ...common, type: 'data_health', minPct: 95.5, windowMin: 30 },
  counter_reset: { ...common, type: 'counter_reset' },
  pf_min: {
    ...common,
    type: 'pf_min',
    min: 0.92,
    lagOnly: false,
    minLoadKw: 15,
    deadband: { abs: 0.01 },
  },
  derived_threshold: {
    ...common,
    type: 'derived_threshold',
    metric: 'i_unbalance',
    levels: { hi: { setpoint: 10, priority: 'low' } },
    deadband: { abs: 1 },
    unit: '%',
  },
};

const built = (f: RuleForm) => {
  const r = formToDoc(f, { siteId: 'site1' });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.doc;
};

describe('rule document round trip', () => {
  for (const type of EDITABLE_TYPES) {
    it(`${type}: document -> form -> document is unchanged and still valid`, () => {
      const parsed = AlarmRuleDocSchema.parse(DOCS[type]);
      const form = docToForm(DOCS[type]);
      expect(form).not.toBeNull();
      const doc = built(form!);
      expect(doc).toEqual(parsed);
      expect(AlarmRuleDocSchema.safeParse(doc).success).toBe(true);
    });
  }

  it('applies the contract defaults to a minimal document', () => {
    const form = docToForm({ type: 'comm_loss', name: 'X', priority: 'low' })!;
    const doc = built(form);
    expect(doc).toMatchObject({ enabled: true, delayOnS: 0, delayOffS: 0, scope: { kind: 'all' } });
  });

  it('is null for a demand rule or a document the schema rejects', () => {
    expect(docToForm({ ...common, type: 'demand_mdi' })).toBeNull();
    expect(docToForm({ ...common, type: 'threshold' })).toBeNull();
    expect(docToForm(null)).toBeNull();
  });

  it('never writes anything the type does not define (no free-text expression can get in)', () => {
    const f = docToForm(DOCS.derived_threshold)!;
    // Even a form carrying fields of other types produces only the type's own keys.
    const doc = built({ ...f, tagKey: 'a + b', delta: '5', maxAgeS: '9', min: '0.5' });
    expect(Object.keys(doc).sort()).toEqual(
      [
        'deadband',
        'delayOffS',
        'delayOnS',
        'enabled',
        'levels',
        'metric',
        'name',
        'priority',
        'schemaVersion',
        'scope',
        'siteId',
        'type',
        'unit',
      ].sort(),
    );
    expect(doc).not.toHaveProperty('tagKey');
    expect(doc).toMatchObject({ metric: 'i_unbalance' });
  });
});

describe('rule form validation', () => {
  const fill = (type: EditableType, over: Partial<RuleForm> = {}): RuleForm => ({
    ...emptyForm(type),
    name: 'Rule',
    ...over,
  });
  const errs = (f: RuleForm) => {
    const r = formToDoc(f, { siteId: 'site1' });
    return r.ok ? {} : r.errors;
  };

  it('every type needs a name and a scope', () => {
    for (const type of EDITABLE_TYPES) {
      expect(errs({ ...emptyForm(type), name: ' ' })['name']).toBe('Give the rule a name');
    }
    expect(errs(fill('comm_loss', { scopeKind: 'node' }))['scope']).toMatch(/Choose/);
    expect(errs(fill('comm_loss', { scopeKind: 'devices' }))['scope']).toMatch(
      /at least one meter/,
    );
    expect(errs(fill('comm_loss'))).toEqual({});
    expect(errs(fill('counter_reset'))).toEqual({});
  });

  it('delays are whole seconds, 0 to 3600', () => {
    expect(errs(fill('comm_loss', { delayOnS: '3601' }))['delayOnS']).toBeDefined();
    expect(errs(fill('comm_loss', { delayOffS: '1.5' }))['delayOffS']).toBeDefined();
    expect(errs(fill('comm_loss', { delayOffS: '' }))['delayOffS']).toBeDefined();
    expect(errs(fill('comm_loss', { delayOnS: '3600' }))).toEqual({});
  });

  it('threshold: a tag, at least one limit with a number, ordered limits, a valid deadband', () => {
    const base = fill('threshold', { tagKey: 'v_an' });
    expect(errs({ ...base, tagKey: '' })['tagKey']).toBe('Choose a tag');
    expect(errs(base)['level.hi']).toBe('Enter a number'); // hi is on with no setpoint
    const noLevel = {
      ...base,
      levels: { ...base.levels, hi: { ...base.levels.hi, on: false } },
    };
    expect(errs(noLevel)['levels']).toBe('Turn on at least one limit');
    const ok = {
      ...base,
      levels: { ...base.levels, hi: { ...base.levels.hi, setpoint: '240' } },
    };
    expect(errs(ok)).toEqual({});
    const crossed = {
      ...ok,
      levels: { ...ok.levels, lo: { on: true, setpoint: '250', priority: 'low' as const } },
    };
    expect(errs(crossed)['levels']).toMatch(/below the high/);
    expect(errs({ ...ok, deadbandMode: 'pct', deadband: '101' })['deadband']).toBeDefined();
    expect(errs({ ...ok, deadbandMode: 'abs', deadband: '-1' })['deadband']).toBeDefined();
    expect(errs({ ...ok, deadbandMode: 'abs', deadband: '2' })).toEqual({});
    expect(errs({ ...ok, nominal: 'abc' })['nominal']).toBe('Enter a number');
  });

  it('rate_of_change: a tag, delta above 0, a window of 1 to 600 s', () => {
    const base = fill('rate_of_change', { tagKey: 'p_kw', delta: '5' });
    expect(errs(base)).toEqual({});
    expect(errs({ ...base, delta: '0' })['delta']).toBeDefined();
    expect(errs({ ...base, delta: '' })['delta']).toBeDefined();
    expect(errs({ ...base, windowS: '601' })['windowS']).toBeDefined();
    expect(errs({ ...base, windowS: '0' })['windowS']).toBeDefined();
    expect(errs({ ...base, tagKey: '' })['tagKey']).toBeDefined();
  });

  it('stale: a tag and an age of 6 to 86400 s', () => {
    const base = fill('stale', { tagKey: 'p_kw' });
    expect(errs(base)).toEqual({});
    expect(errs({ ...base, maxAgeS: '5' })['maxAgeS']).toBeDefined();
    expect(errs({ ...base, maxAgeS: '86401' })['maxAgeS']).toBeDefined();
    expect(errs({ ...base, tagKey: '' })['tagKey']).toBeDefined();
  });

  it('data_health: 1 to 100 percent over 5 to 1440 minutes', () => {
    const base = fill('data_health');
    expect(errs(base)).toEqual({});
    expect(errs({ ...base, minPct: '0.5' })['minPct']).toBeDefined();
    expect(errs({ ...base, minPct: '101' })['minPct']).toBeDefined();
    expect(errs({ ...base, windowMin: '4' })['windowMin']).toBeDefined();
    expect(errs({ ...base, windowMin: '1441' })['windowMin']).toBeDefined();
  });

  it('pf_min: above 0 up to 1, optional minimum load, deadband', () => {
    const base = fill('pf_min');
    expect(errs(base)).toEqual({});
    expect(errs({ ...base, min: '0' })['min']).toBeDefined();
    expect(errs({ ...base, min: '1.1' })['min']).toBeDefined();
    expect(errs({ ...base, minLoadKw: '-1' })['minLoadKw']).toBeDefined();
    expect(errs({ ...base, minLoadKw: 'x' })['minLoadKw']).toBeDefined();
    expect(errs({ ...base, deadbandMode: 'pct', deadband: '' })['deadband']).toBeDefined();
  });

  it('derived_threshold: a metric from the list and at least one limit', () => {
    const base = fill('derived_threshold');
    expect(errs(base)['level.hi']).toBeDefined();
    const ok = { ...base, levels: { ...base.levels, hi: { ...base.levels.hi, setpoint: '2' } } };
    expect(errs(ok)).toEqual({});
    expect(built(ok)).toMatchObject({ metric: 'v_unbalance', levels: { hi: { setpoint: 2 } } });
  });

  it('keeps a saved rule id, site and category when it is edited', () => {
    const f = docToForm(DOCS.threshold)!;
    expect(built({ ...f, name: 'Renamed' })).toMatchObject({
      id: 'r-1',
      siteId: 'site1',
      category: 'power_quality',
      name: 'Renamed',
    });
  });
});

describe('stale "any tag" and the derived unit', () => {
  it('stale with tagKey * round-trips unchanged', () => {
    const doc = { ...common, type: 'stale', tagKey: '*', maxAgeS: 30 };
    const f = docToForm(doc)!;
    expect(f.tagKey).toBe('*');
    expect(built(f)).toEqual(AlarmRuleDocSchema.parse(doc));
  });

  it('* is not a tag for any other type', () => {
    const f = { ...emptyForm('rate_of_change'), name: 'R', tagKey: '*', delta: '5' };
    const r = formToDoc(f);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors['tagKey']).toBe('Choose a tag');
  });

  it('a derived rule always carries its metric unit, whatever the stored one', () => {
    const f = docToForm({ ...DOCS.derived_threshold, unit: 'furlongs' })!;
    expect(built({ ...f, metric: 'i_load_pct_max' })).toMatchObject({ unit: '% of rated' });
  });
});
