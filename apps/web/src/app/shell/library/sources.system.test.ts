import { describe, expect, it } from 'vitest';
import type { LibraryItemSummary } from '@qtech-ems/contracts';
import { buildSource } from './sources';

const sys = (id: string, name: string, folder: string): LibraryItemSummary => ({
  id,
  kind: 'dashboard',
  scope: 'system',
  siteId: null,
  ownerId: null,
  ownerName: null,
  name,
  folder,
  schemaVersion: 1,
  revision: 0,
  createdAt: null,
  updatedAt: null,
});

describe('buildSource with API system dashboards (SD1)', () => {
  const stored = {
    mine: [],
    shared: [],
    system: [
      sys('sys-plant-energy-summary', 'Plant Summary', '1 - Plant Energy'),
      sys('sys-operations-live', 'Live Load & Demand', '2 - Operations'),
    ],
  };
  const items = (folderId: string) =>
    buildSource('dashboards', stored)!
      .folders()
      .find((f) => f.id === folderId)!.items;

  it('gives listed system rows their stable API id, still read-only', () => {
    const summary = items('plant-energy').find((i) => i.id === 'summary')!;
    expect(summary).toMatchObject({ system: true, apiId: 'sys-plant-energy-summary', revision: 0 });
    expect(items('operations').find((i) => i.id === 'live')).toMatchObject({
      system: true,
      apiId: 'sys-operations-live',
    });
  });

  it('leaves rows the API does not list without an id (Copy stays disabled)', () => {
    const annual = items('plant-energy').find((i) => i.id === 'annual')!;
    expect(annual.system).toBe(true);
    expect(annual.apiId).toBeUndefined();
  });

  it('gives no ids while the list is not loaded', () => {
    const none = buildSource('dashboards', null)!
      .folders()
      .flatMap((f) => f.items);
    expect(none.some((i) => i.apiId)).toBe(false);
  });
});
