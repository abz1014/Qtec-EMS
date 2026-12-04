import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateHierarchy } from '@qtech-ems/contracts';
import { fixtureHierarchyDoc } from './topology';

afterEach(() => {
  sessionStorage.clear();
  vi.resetModules();
  vi.unstubAllGlobals();
});

async function loadWith(search: string) {
  window.history.replaceState(null, '', `/${search}`);
  vi.stubEnv('VITE_MOCK', '1');
  await import('./session');
}

describe('fixture session role', () => {
  it('?fixture=mockup defaults the role to admin', async () => {
    await loadWith('?fixture=mockup');
    expect(sessionStorage.getItem('ems.mock.role')).toBe('admin');
  });
  it('?fixture=off clears the role the fixture set', async () => {
    sessionStorage.setItem('ems.mock.role', 'admin');
    await loadWith('?fixture=off');
    expect(sessionStorage.getItem('ems.mock.role')).toBeNull();
  });
});

describe('fixture hierarchy ratings', () => {
  it('is valid and ratingKva sits only on a transformer', () => {
    const doc = fixtureHierarchyDoc();
    expect(validateHierarchy(doc)).toEqual([]);
    for (const n of doc.nodes) if (n.ratingKva !== undefined) expect(n.kind).toBe('transformer');
  });
});
