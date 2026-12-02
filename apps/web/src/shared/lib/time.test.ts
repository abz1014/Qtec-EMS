import { describe, expect, it } from 'vitest';
import { fmtOfflineLabel } from './time';

describe('fmtOfflineLabel', () => {
  it('says Never connected when the meter has never produced a reading', () => {
    expect(fmtOfflineLabel(null)).toBe('Never connected');
    expect(fmtOfflineLabel(undefined)).toBe('Never connected');
  });
  it('names the time of the last reading otherwise', () => {
    const now = new Date('2026-12-02T12:00:00Z');
    expect(fmtOfflineLabel('2026-12-02T10:30:00Z', now)).toBe('Comm fail since 15:30');
  });
});
