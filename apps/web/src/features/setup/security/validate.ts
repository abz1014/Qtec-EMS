import {
  SECURITY_SETTING_BOUNDS,
  SECURITY_SETTING_KEYS,
  type SecuritySettingKey,
  type SecuritySettingValues,
  type SecuritySettingsUpdate,
} from '@qtech-ems/contracts';

/** Form state: the text of every field. Blank means null where the key allows it. */
export type SecurityForm = Record<SecuritySettingKey, string>;

export interface FieldParse {
  value: number | null;
  error?: string;
}

const fmt = new Intl.NumberFormat('en-GB');

/**
 * Reads one field. The bounds are the API's (`SECURITY_SETTING_BOUNDS`); for the idle limit the upper bound is the
 * install limit (`envIdleMax`, minutes), as the API refuses a larger value.
 */
export function parseField(key: SecuritySettingKey, text: string, envIdleMax: number): FieldParse {
  const b = SECURITY_SETTING_BOUNDS[key];
  const isIdle = key === 'session_idle_minutes';
  const max = isIdle ? Math.min(b.max, envIdleMax) : b.max;
  const bad = `Enter a whole number from ${fmt.format(b.min)} to ${fmt.format(max)}${b.nullable ? ', or leave blank' : ''}`;
  const raw = text.trim();
  if (raw === '') return b.nullable ? { value: null } : { value: null, error: bad };
  if (!/^\d+$/.test(raw)) return { value: null, error: bad };
  const n = Number(raw);
  if (isIdle && n > envIdleMax)
    return {
      value: null,
      error: `Above this system's limit of ${fmt.format(envIdleMax)} minutes; lower it or leave blank`,
    };
  if (n < b.min || n > max) return { value: null, error: bad };
  return { value: n };
}

export function toForm(values: SecuritySettingValues): SecurityForm {
  return Object.fromEntries(
    SECURITY_SETTING_KEYS.map((k) => [k, values[k] === null ? '' : String(values[k])]),
  ) as SecurityForm;
}

export interface SecurityValidation {
  errors: Partial<Record<SecuritySettingKey, string>>;
  /** The keys whose value differs from the saved one (empty while any field is invalid). */
  update: SecuritySettingsUpdate;
  valid: boolean;
  dirty: boolean;
}

export function validateSecurity(
  form: SecurityForm,
  saved: SecuritySettingValues,
  envIdleMax: number,
): SecurityValidation {
  const errors: Partial<Record<SecuritySettingKey, string>> = {};
  const changed: Record<string, number | null> = {};
  for (const k of SECURITY_SETTING_KEYS) {
    const p = parseField(k, form[k], envIdleMax);
    if (p.error) errors[k] = p.error;
    else if (p.value !== saved[k]) changed[k] = p.value;
  }
  const valid = Object.keys(errors).length === 0;
  return {
    errors,
    valid,
    dirty: Object.keys(changed).length > 0,
    update: valid ? (changed as SecuritySettingsUpdate) : {},
  };
}

/** The label of each field, as the page shows it. */
export const FIELD_LABELS: Record<SecuritySettingKey, string> = {
  session_idle_minutes: 'Sign out after idle (minutes)',
  password_min_length: 'Minimum password length',
  password_history: 'Past passwords that cannot be reused',
  lockout_threshold: 'Failed sign-ins before lockout',
  lockout_minutes: 'Lockout length (minutes)',
  alarm_retention_days: 'Keep alarm history (days)',
  audit_retention_days: 'Keep audit log (days)',
  report_retention_days: 'Keep report files (days)',
  incident_window_s: 'Grouping window (seconds)',
  incident_quiet_s: 'Quiet time to close (seconds)',
};

/** Replaces the raw setting names in an API message with the labels of the fields. */
export function labelise(message: string): string {
  let out = message;
  for (const k of SECURITY_SETTING_KEYS)
    out = out.split(`"${k}"`).join(k).split(k).join(FIELD_LABELS[k]);
  return out;
}

/** True when any field's text differs from the text of the values the form was loaded from. */
export function formDiffers(form: SecurityForm, loaded: SecuritySettingValues): boolean {
  const base = toForm(loaded);
  return SECURITY_SETTING_KEYS.some((k) => form[k] !== base[k]);
}
