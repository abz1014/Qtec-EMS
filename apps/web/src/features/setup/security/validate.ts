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
  const max = key === 'session_idle_minutes' ? Math.min(b.max, envIdleMax) : b.max;
  const range = `from ${fmt.format(b.min)} to ${fmt.format(max)}`;
  const raw = text.trim();
  if (raw === '') {
    return b.nullable ? { value: null } : { value: null, error: `Enter a whole number ${range}` };
  }
  if (!/^\d+$/.test(raw))
    return {
      value: null,
      error: `Enter a whole number ${range}${b.nullable ? ', or leave blank' : ''}`,
    };
  const n = Number(raw);
  if (n < b.min || n > max)
    return { value: null, error: `Must be ${range}${b.nullable ? ', or blank' : ''}` };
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
