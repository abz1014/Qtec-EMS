import { describe, expect, it } from 'vitest';
import {
  BUILTIN_EDIT_REASON,
  NO_EDIT_ROLE_REASON,
  SHARED_EDIT_REASON,
  copyName,
  editDeniedReason,
  isSystemDocId,
  myDashboardPath,
} from './model';

const perms = { canPrivate: true, canShared: false };

describe('dashboard page model', () => {
  it('built-in dashboards are read-only with the copy hint', () => {
    expect(isSystemDocId('sys-plant-energy-summary')).toBe(true);
    expect(editDeniedReason('sys-plant-energy-summary', null, perms)).toBe(BUILTIN_EDIT_REASON);
  });
  it('my dashboards follow the role', () => {
    expect(editDeniedReason('u-1', { scope: 'private' }, perms)).toBeUndefined();
    expect(editDeniedReason('u-1', { scope: 'private' }, { ...perms, canPrivate: false })).toBe(
      NO_EDIT_ROLE_REASON,
    );
    expect(editDeniedReason('u-1', { scope: 'shared' }, perms)).toBe(SHARED_EDIT_REASON);
    expect(
      editDeniedReason('u-1', { scope: 'shared' }, { canPrivate: true, canShared: true }),
    ).toBeUndefined();
  });
  it('nothing is denied before the session is known', () => {
    expect(
      editDeniedReason('u-1', null, { canPrivate: false, canShared: false, unknown: true }),
    ).toBeUndefined();
  });
  it('builds the copy name and route', () => {
    expect(copyName('Plant Summary')).toBe('Copy of Plant Summary');
    expect(myDashboardPath('a b')).toBe('/dashboards/my/a%20b');
  });
});
