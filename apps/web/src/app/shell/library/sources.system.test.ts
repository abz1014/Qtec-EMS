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

describe('folders of stored dashboards', () => {
  const own = (id: string, folder: string, createdAt: string | null): LibraryItemSummary => ({
    ...sys(id, id, folder),
    scope: 'private',
    ownerId: 'u1',
    revision: 2,
    createdAt,
  });
  const folders = (mine: LibraryItemSummary[], shared: LibraryItemSummary[] = []) =>
    buildSource('dashboards', { mine, shared })!.folders();

  it('follow "My Dashboards" by name and keep its URL segment', () => {
    const list = folders(
      [own('a', 'Water', null), own('b', '', null)],
      [{ ...own('c', 'air', null), scope: 'shared' }],
    );
    expect(list.map((f) => [f.id, f.path, f.name])).toEqual([
      ['plant-energy', undefined, '1 - Plant Energy'],
      ['operations', undefined, '2 - Operations'],
      ['my', undefined, '3 - My Dashboards'],
      ['folder:air', 'my', 'air'],
      ['folder:water', 'my', 'Water'],
    ]);
    expect(list[2]!.items.map((i) => i.id)).toEqual(['b']);
    expect(list[3]!.items[0]).toMatchObject({ id: 'c', folder: 'air', badge: 'Shared' });
  });

  it('take the spelling of the oldest dashboard, by createdAt then id', () => {
    const t = '2026-01-01T00:00:00.000Z';
    const list = folders([
      own('b', 'PUMPS', t),
      own('a', 'Pumps ', t),
      own('0', 'pumps', '2026-02-01T00:00:00.000Z'),
    ]);
    expect(list.slice(3).map((f) => f.name)).toEqual(['Pumps']);
    expect(list[3]!.items.map((i) => i.folder)).toEqual(['Pumps', 'Pumps', 'Pumps']);
  });
});
