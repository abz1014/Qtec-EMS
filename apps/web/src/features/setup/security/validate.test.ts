import { SYSTEM_SETTING_DEFAULTS, type SecuritySettingValues } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import { formDiffers, labelise, parseField, toForm, validateSecurity } from './validate';

const SAVED = SYSTEM_SETTING_DEFAULTS as unknown as SecuritySettingValues;
const ENV = 720;

describe('parseField', () => {
  it('accepts whole numbers inside the bounds, edges included', () => {
    expect(parseField('password_min_length', '8', ENV)).toEqual({ value: 8 });
    expect(parseField('password_min_length', '128', ENV)).toEqual({ value: 128 });
    expect(parseField('password_history', '0', ENV)).toEqual({ value: 0 });
  });
  it('names the bound when a value is out of range', () => {
    expect(parseField('password_min_length', '7', ENV).error).toBe(
      'Enter a whole number from 8 to 128',
    );
    expect(parseField('lockout_minutes', '1441', ENV).error).toBe(
      'Enter a whole number from 1 to 1,440',
    );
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
  it('audit retention starts at 30 and report retention at 1, with the bound in the message', () => {
    expect(parseField('audit_retention_days', '29', ENV).error).toBe(
      'Enter a whole number from 30 to 36,500, or leave blank',
    );
    expect(parseField('audit_retention_days', '30', ENV)).toEqual({ value: 30 });
    expect(parseField('report_retention_days', '0', ENV).error).toBe(
      'Enter a whole number from 1 to 36,500',
    );
    expect(parseField('report_retention_days', '', ENV).error).toBe(
      'Enter a whole number from 1 to 36,500',
    );
    expect(parseField('report_retention_days', '30', ENV)).toEqual({ value: 30 });
  });
  it('caps the idle limit at the install limit', () => {
    expect(parseField('session_idle_minutes', '720', ENV)).toEqual({ value: 720 });
    expect(parseField('session_idle_minutes', '721', ENV).error).toBe(
      "Above this system's limit of 720 minutes; lower it or leave blank",
    );
    expect(parseField('session_idle_minutes', '4', ENV).error).toBe(
      'Enter a whole number from 5 to 720, or leave blank',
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
    expect(v.errors.password_min_length).toBe('Enter a whole number from 8 to 128');
  });
});

describe('labelise and formDiffers', () => {
  it('swaps raw setting names for the field labels', () => {
    expect(labelise('lockout_threshold must be a whole number between 3 and 50')).toBe(
      'Failed sign-ins before lockout must be a whole number between 3 and 50',
    );
    expect(labelise('body: unknown setting "foo"')).toBe('body: unknown setting "foo"');
  });
  it('compares the text with the loaded values, invalid edits included', () => {
    expect(formDiffers(toForm(SAVED), SAVED)).toBe(false);
    expect(formDiffers({ ...toForm(SAVED), lockout_threshold: 'x' }, SAVED)).toBe(true);
  });
});
