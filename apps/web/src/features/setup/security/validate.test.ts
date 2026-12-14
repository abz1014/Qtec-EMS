import { SYSTEM_SETTING_DEFAULTS, type SecuritySettingValues } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import { parseField, toForm, validateSecurity } from './validate';

const SAVED = SYSTEM_SETTING_DEFAULTS as unknown as SecuritySettingValues;
const ENV = 720;

describe('parseField', () => {
  it('accepts whole numbers inside the bounds, edges included', () => {
    expect(parseField('password_min_length', '8', ENV)).toEqual({ value: 8 });
    expect(parseField('password_min_length', '128', ENV)).toEqual({ value: 128 });
    expect(parseField('password_history', '0', ENV)).toEqual({ value: 0 });
  });
  it('names the bound when a value is out of range', () => {
    expect(parseField('password_min_length', '7', ENV).error).toBe('Must be from 8 to 128');
    expect(parseField('lockout_minutes', '1441', ENV).error).toBe('Must be from 1 to 1,440');
  });
  it('refuses text, decimals and blanks of a required field', () => {
    for (const t of ['abc', '1.5', '-3', '1e3', ''])
      expect(parseField('lockout_threshold', t, ENV).error).toBe(
        'Enter a whole number from 3 to 50',
      );
  });
  it('blank is null where the key allows it', () => {
    expect(parseField('session_idle_minutes', '', ENV)).toEqual({ value: null });
    expect(parseField('audit_retention_days', ' ', ENV)).toEqual({ value: null });
  });
  it('caps the idle limit at the install limit', () => {
    expect(parseField('session_idle_minutes', '720', ENV)).toEqual({ value: 720 });
    expect(parseField('session_idle_minutes', '721', ENV).error).toBe(
      'Must be from 5 to 720, or blank',
    );
    expect(parseField('session_idle_minutes', '4', ENV).error).toBe(
      'Must be from 5 to 720, or blank',
    );
  });
});

describe('validateSecurity', () => {
  it('is clean and not dirty for the saved values', () => {
    const v = validateSecurity(toForm(SAVED), SAVED, ENV);
    expect(v).toMatchObject({ valid: true, dirty: false, update: {} });
  });
  it('sends only the keys that changed', () => {
    const f = { ...toForm(SAVED), lockout_threshold: '7', audit_retention_days: '365' };
    const v = validateSecurity(f, SAVED, ENV);
    expect(v.update).toEqual({ lockout_threshold: 7, audit_retention_days: 365 });
    expect(v.dirty).toBe(true);
  });
  it('clearing the audit limit sends null', () => {
    const saved = { ...SAVED, audit_retention_days: 365 };
    const v = validateSecurity({ ...toForm(saved), audit_retention_days: '' }, saved, ENV);
    expect(v.update).toEqual({ audit_retention_days: null });
  });
  it('an invalid field blocks the whole save', () => {
    const v = validateSecurity({ ...toForm(SAVED), password_min_length: '3' }, SAVED, ENV);
    expect(v.valid).toBe(false);
    expect(v.update).toEqual({});
    expect(v.errors.password_min_length).toBe('Must be from 8 to 128');
  });
});
