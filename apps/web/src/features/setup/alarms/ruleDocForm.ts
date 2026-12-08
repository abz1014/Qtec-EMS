import {
  AlarmRuleDocSchema,
  type AlarmCategory,
  type AlarmPriorityV2,
  type AlarmRuleDoc,
  type RuleDocType,
} from '@qtech-ems/contracts';

/**
 * Form model of the rule documents (`AlarmRuleDoc`) a user can create here. The contract's zod schema is the
 * authority on every field; this file only maps text inputs to a document and back, and words the problems.
 * A rule is structured data (a tag, numbers, an enum): there is no free-text expression anywhere.
 */

/** Types the rule editor handles. `demand_mdi` has its own section (source picker). */
export const EDITABLE_TYPES = [
  'threshold',
  'rate_of_change',
  'stale',
  'comm_loss',
  'data_health',
  'counter_reset',
  'pf_min',
  'derived_threshold',
] as const satisfies readonly RuleDocType[];
export type EditableType = (typeof EDITABLE_TYPES)[number];

export const isEditableType = (t: string): t is EditableType =>
  (EDITABLE_TYPES as readonly string[]).includes(t);

export const TYPE_INFO: Record<EditableType, { label: string; help: string }> = {
  threshold: {
    label: 'Limit on a tag',
    help: 'Raised when a reading goes above or below the limits you set (high-high, high, low, low-low).',
  },
  rate_of_change: {
    label: 'Rate of change',
    help: 'Raised when a reading rises or falls by more than a set amount within a short window.',
  },
  stale: {
    label: 'Stale value',
    help: 'Raised when a reading has not updated for longer than the allowed age.',
  },
  comm_loss: {
    label: 'Communication loss',
    help: 'Raised when a meter in scope stops answering.',
  },
  data_health: {
    label: 'Data health',
    help: 'Raised when the share of good readings over a window drops below the minimum.',
  },
  counter_reset: {
    label: 'Counter reset',
    help: 'Raised when an energy counter goes backwards, which means the meter was reset.',
  },
  pf_min: {
    label: 'Power factor minimum',
    help: 'Raised when the power factor stays below the minimum.',
  },
  derived_threshold: {
    label: 'Derived limit',
    help: 'Raised when a value worked out from the phases (unbalance, load) crosses a limit. Choose it from the list; nothing is typed in as a formula.',
  },
};

export const DERIVED_METRICS = [
  { id: 'v_unbalance', label: 'Voltage unbalance', unit: '%' },
  { id: 'i_unbalance', label: 'Current unbalance', unit: '%' },
  { id: 'i_load_pct_max', label: 'Highest phase current load', unit: '% of rated' },
] as const;
export type DerivedMetric = (typeof DERIVED_METRICS)[number]['id'];

export const LEVEL_KEYS = ['hihi', 'hi', 'lo', 'lolo'] as const;
export type LevelKey = (typeof LEVEL_KEYS)[number];
export const LEVEL_LABEL: Record<LevelKey, string> = {
  hihi: 'High-high (above)',
  hi: 'High (above)',
  lo: 'Low (below)',
  lolo: 'Low-low (below)',
};

export const PRIORITY_LABEL: Record<AlarmPriorityV2, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  info: 'Info',
};

export interface LevelForm {
  on: boolean;
  setpoint: string;
  priority: AlarmPriorityV2;
}

export type ScopeKind = 'all' | 'node' | 'devices';
export type DeadbandMode = 'none' | 'abs' | 'pct';

/** Everything the form edits, as text where the user types. Unused groups for the type are ignored. */
export interface RuleForm {
  type: EditableType;
  name: string;
  enabled: boolean;
  priority: AlarmPriorityV2;
  notes: string;
  scopeKind: ScopeKind;
  scopeNodeId: string;
  includeDescendants: boolean;
  scopeDeviceIds: string[];
  delayOnS: string;
  delayOffS: string;
  tagKey: string;
  phaseTagKeys: string[];
  levels: Record<LevelKey, LevelForm>;
  deadbandMode: DeadbandMode;
  deadband: string;
  nominal: string;
  unit: string;
  delta: string;
  windowS: string;
  direction: 'rise' | 'fall' | 'both';
  maxAgeS: string;
  minPct: string;
  windowMin: string;
  min: string;
  lagOnly: boolean;
  minLoadKw: string;
  metric: DerivedMetric;
  /** Fields the form does not edit but a saved document keeps. */
  keep: { id?: string; siteId?: string; category?: AlarmCategory };
}

export function emptyForm(type: EditableType): RuleForm {
  const level = (priority: AlarmPriorityV2): LevelForm => ({ on: false, setpoint: '', priority });
  return {
    type,
    name: '',
    enabled: true,
    priority: 'medium',
    notes: '',
    scopeKind: 'all',
    scopeNodeId: '',
    includeDescendants: true,
    scopeDeviceIds: [],
    delayOnS: '0',
    delayOffS: '0',
    tagKey: '',
    phaseTagKeys: [],
    levels: {
      hihi: level('high'),
      hi: { ...level('medium'), on: true },
      lo: level('medium'),
      lolo: level('high'),
    },
    deadbandMode: 'none',
    deadband: '',
    nominal: '',
    unit: '',
    delta: '',
    windowS: '10',
    direction: 'both',
    maxAgeS: '60',
    minPct: '90',
    windowMin: '60',
    min: '0.9',
    lagOnly: true,
    minLoadKw: '',
    metric: 'v_unbalance',
    keep: {},
  };
}

const t = (v: number | undefined): string => (v === undefined ? '' : String(v));

/** The form for a stored document; null when it is not a document this editor handles (for example a demand rule). */
export function docToForm(raw: unknown): RuleForm | null {
  const parsed = AlarmRuleDocSchema.safeParse(raw);
  if (!parsed.success) return null;
  const d = parsed.data;
  if (!isEditableType(d.type)) return null;
  const f = emptyForm(d.type);
  f.name = d.name;
  f.enabled = d.enabled;
  f.priority = d.priority;
  f.notes = d.notes ?? '';
  f.scopeKind = d.scope.kind;
  if (d.scope.kind === 'node') {
    f.scopeNodeId = d.scope.id;
    f.includeDescendants = d.scope.includeDescendants;
  }
  if (d.scope.kind === 'devices') f.scopeDeviceIds = [...d.scope.ids];
  f.delayOnS = String(d.delayOnS);
  f.delayOffS = String(d.delayOffS);
  f.keep = {
    ...(d.id !== undefined ? { id: d.id } : {}),
    ...(d.siteId !== undefined ? { siteId: d.siteId } : {}),
    ...(d.category !== undefined ? { category: d.category } : {}),
  };
  const applyLevels = (
    levels: Partial<Record<LevelKey, { setpoint: number; priority: AlarmPriorityV2 }>>,
  ) => {
    for (const k of LEVEL_KEYS) {
      const l = levels[k];
      f.levels[k] = l
        ? { on: true, setpoint: String(l.setpoint), priority: l.priority }
        : { ...f.levels[k], on: false, setpoint: '' };
    }
  };
  const applyDeadband = (db: { abs?: number; pct?: number } | undefined) => {
    if (db?.abs !== undefined) {
      f.deadbandMode = 'abs';
      f.deadband = String(db.abs);
    } else if (db?.pct !== undefined) {
      f.deadbandMode = 'pct';
      f.deadband = String(db.pct);
    }
  };
  switch (d.type) {
    case 'threshold':
      f.tagKey = d.tagKey;
      f.phaseTagKeys = [...(d.phaseTagKeys ?? [])];
      applyLevels(d.levels);
      applyDeadband(d.deadband);
      f.nominal = t(d.nominal);
      f.unit = d.unit ?? '';
      break;
    case 'rate_of_change':
      f.tagKey = d.tagKey;
      f.delta = String(d.delta);
      f.windowS = String(d.windowS);
      f.direction = d.direction;
      f.unit = d.unit ?? '';
      break;
    case 'stale':
      f.tagKey = d.tagKey;
      f.maxAgeS = String(d.maxAgeS);
      break;
    case 'data_health':
      f.minPct = String(d.minPct);
      f.windowMin = String(d.windowMin);
      break;
    case 'pf_min':
      f.min = String(d.min);
      f.lagOnly = d.lagOnly;
      f.minLoadKw = t(d.minLoadKw);
      applyDeadband(d.deadband);
      break;
    case 'derived_threshold':
      f.metric = d.metric;
      applyLevels(d.levels);
      applyDeadband(d.deadband);
      f.unit = d.unit ?? '';
      break;
    default:
      break;
  }
  return f;
}

export type FormErrors = Partial<Record<string, string>>;

/** A number from text: '' is "not given" (undefined), anything else must be a finite number (NaN otherwise). */
const num = (text: string): number | undefined => {
  const s = text.trim();
  return s === '' ? undefined : /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s) ? Number(s) : NaN;
};
const int = (text: string): number | undefined => {
  const n = num(text);
  return n === undefined || Number.isNaN(n) ? n : Number.isInteger(n) ? n : NaN;
};

export const FIELD_PROBLEM = {
  number: 'Enter a number',
  whole: 'Enter a whole number',
} as const;

export interface BuildContext {
  /** The site a new rule belongs to. */
  siteId?: string;
}

export type BuildResult = { ok: true; doc: AlarmRuleDoc } | { ok: false; errors: FormErrors };

/**
 * The document for a form, or the problems in plain words keyed by field (`name`, `scope`, `tagKey`, `levels`,
 * `level.hi`, `deadband`, `delta` ...). The contract schema has the last word: anything it still rejects is
 * reported under `form`.
 */
export function formToDoc(f: RuleForm, ctx: BuildContext = {}): BuildResult {
  const errors: FormErrors = {};
  const doc: Record<string, unknown> = {
    schemaVersion: 1,
    type: f.type,
    name: f.name.trim(),
    enabled: f.enabled,
    priority: f.priority,
  };
  const siteId = f.keep.siteId ?? ctx.siteId;
  if (f.keep.id !== undefined) doc['id'] = f.keep.id;
  if (siteId !== undefined) doc['siteId'] = siteId;
  if (f.keep.category !== undefined) doc['category'] = f.keep.category;
  if (f.notes.trim() !== '') doc['notes'] = f.notes.trim();

  if (f.name.trim() === '') errors['name'] = 'Give the rule a name';
  else if (f.name.trim().length > 120) errors['name'] = 'At most 120 characters';
  if (f.notes.trim().length > 500) errors['notes'] = 'At most 500 characters';

  if (f.scopeKind === 'all') doc['scope'] = { kind: 'all' };
  else if (f.scopeKind === 'node') {
    if (f.scopeNodeId === '') errors['scope'] = 'Choose the area, feeder or meter the rule covers';
    doc['scope'] = { kind: 'node', id: f.scopeNodeId, includeDescendants: f.includeDescendants };
  } else {
    if (f.scopeDeviceIds.length === 0) errors['scope'] = 'Tick at least one meter';
    doc['scope'] = { kind: 'devices', ids: f.scopeDeviceIds };
  }

  for (const [key, text] of [
    ['delayOnS', f.delayOnS],
    ['delayOffS', f.delayOffS],
  ] as const) {
    const n = int(text);
    if (n === undefined || Number.isNaN(n) || n < 0 || n > 3600)
      errors[key] = 'Whole seconds, 0 to 3600';
    else doc[key] = n;
  }

  const tag = () => {
    // `*` (any tag, newest reading) is the stale rule's only.
    if (f.tagKey.trim() === '' || (f.tagKey === '*' && f.type !== 'stale'))
      errors['tagKey'] = 'Choose a tag';
    else if (f.tagKey.length > 64) errors['tagKey'] = 'At most 64 characters';
    doc['tagKey'] = f.tagKey;
  };
  const unit = () => {
    if (f.unit.trim() !== '') doc['unit'] = f.unit.trim();
    if (f.unit.trim().length > 16) errors['unit'] = 'At most 16 characters';
  };
  const deadband = () => {
    if (f.deadbandMode === 'none') return;
    const n = num(f.deadband);
    const max = f.deadbandMode === 'pct' ? 100 : Infinity;
    if (n === undefined || Number.isNaN(n) || n < 0 || n > max)
      errors['deadband'] =
        f.deadbandMode === 'pct' ? 'A number from 0 to 100' : 'A number, 0 or more';
    else doc['deadband'] = { [f.deadbandMode]: n };
  };
  const levels = () => {
    const out: Record<string, { setpoint: number; priority: AlarmPriorityV2 }> = {};
    for (const k of LEVEL_KEYS) {
      const l = f.levels[k];
      if (!l.on) continue;
      const n = num(l.setpoint);
      if (n === undefined || Number.isNaN(n)) errors[`level.${k}`] = FIELD_PROBLEM.number;
      else out[k] = { setpoint: n, priority: l.priority };
    }
    if (Object.keys(out).length === 0 && !LEVEL_KEYS.some((k) => errors[`level.${k}`]))
      errors['levels'] = 'Turn on at least one limit';
    // A high limit must sit above a low one, or the rule would be raised for every reading.
    const hi = out['hi']?.setpoint ?? out['hihi']?.setpoint;
    const lo = out['lo']?.setpoint ?? out['lolo']?.setpoint;
    if (hi !== undefined && lo !== undefined && lo >= hi)
      errors['levels'] = 'Low limits must be below the high limits';
    if (out['hihi'] && out['hi'] && out['hihi'].setpoint < out['hi'].setpoint)
      errors['level.hihi'] = 'High-high must not be below high';
    if (out['lolo'] && out['lo'] && out['lolo'].setpoint > out['lo'].setpoint)
      errors['level.lolo'] = 'Low-low must not be above low';
    doc['levels'] = out;
  };

  switch (f.type) {
    case 'threshold': {
      tag();
      levels();
      deadband();
      unit();
      const nom = num(f.nominal);
      if (Number.isNaN(nom)) errors['nominal'] = FIELD_PROBLEM.number;
      else if (nom !== undefined) doc['nominal'] = nom;
      if (f.phaseTagKeys.length > 6) errors['phaseTagKeys'] = 'At most 6 phase tags';
      if (f.phaseTagKeys.length > 0) doc['phaseTagKeys'] = f.phaseTagKeys;
      break;
    }
    case 'rate_of_change': {
      tag();
      unit();
      const d = num(f.delta);
      if (d === undefined || Number.isNaN(d) || d <= 0) errors['delta'] = 'A number above 0';
      else doc['delta'] = d;
      const w = int(f.windowS);
      if (w === undefined || Number.isNaN(w) || w < 1 || w > 600)
        errors['windowS'] = 'Whole seconds, 1 to 600';
      else doc['windowS'] = w;
      doc['direction'] = f.direction;
      break;
    }
    case 'stale': {
      tag();
      const a = int(f.maxAgeS);
      if (a === undefined || Number.isNaN(a) || a < 6 || a > 86400)
        errors['maxAgeS'] = 'Whole seconds, 6 to 86400';
      else doc['maxAgeS'] = a;
      break;
    }
    case 'data_health': {
      const p = num(f.minPct);
      if (p === undefined || Number.isNaN(p) || p < 1 || p > 100)
        errors['minPct'] = 'A number from 1 to 100';
      else doc['minPct'] = p;
      const w = int(f.windowMin);
      if (w === undefined || Number.isNaN(w) || w < 5 || w > 1440)
        errors['windowMin'] = 'Whole minutes, 5 to 1440';
      else doc['windowMin'] = w;
      break;
    }
    case 'pf_min': {
      const m = num(f.min);
      if (m === undefined || Number.isNaN(m) || m <= 0 || m > 1)
        errors['min'] = 'A number above 0, up to 1';
      else doc['min'] = m;
      doc['lagOnly'] = f.lagOnly;
      const kw = num(f.minLoadKw);
      if (Number.isNaN(kw) || (kw !== undefined && kw < 0))
        errors['minLoadKw'] = 'A number, 0 or more';
      else if (kw !== undefined) doc['minLoadKw'] = kw;
      deadband();
      break;
    }
    case 'derived_threshold':
      doc['metric'] = f.metric;
      levels();
      deadband();
      // The unit is the metric's own: not typed in.
      doc['unit'] = DERIVED_METRICS.find((m) => m.id === f.metric)?.unit;
      break;
    case 'comm_loss':
    case 'counter_reset':
      break;
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const parsed = AlarmRuleDocSchema.safeParse(doc);
  if (!parsed.success)
    return {
      ok: false,
      errors: {
        form: parsed.error.issues
          .map((i) => `${i.path.map(String).join('.') || 'rule'}: ${i.message}`)
          .join('; '),
      },
    };
  return { ok: true, doc: parsed.data };
}
