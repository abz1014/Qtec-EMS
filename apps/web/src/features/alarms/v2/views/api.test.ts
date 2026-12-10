import { describe, expect, it } from 'vitest';
import { AlarmViewDocSchema, type HierarchyResponse } from '@qtech-ems/contracts';
import { ALARMS_PAGES, DEFAULT_TOOLBAR, NO_DEVICE, type ToolbarState } from '../model';
import {
  NO_METERS_REASON,
  TOO_MANY_REASON,
  canSaveView,
  docToState,
  pageOfView,
  toolbarToDoc as check,
} from './api';

/** The doc of a toolbar that can be saved (fails the test with the reason otherwise). */
const toolbarToDoc = (...a: Parameters<typeof check>) => {
  const r = check(...a);
  return r.ok ? r.doc : null;
};

const page = (id: string) => ALARMS_PAGES.find((p) => p.id === id)!;
const tb = (over: Partial<ToolbarState> = {}): ToolbarState => ({ ...DEFAULT_TOOLBAR, ...over });

const node = (id: string, parentId: string | null, name: string, extra = {}) => ({
  id,
  parentId,
  name,
  kind: 'group',
  deviceId: null,
  isTotal: false,
  ...extra,
});
const h = {
  nodes: [
    node('root', null, 'Plant'),
    node('m1', 'root', 'Meter 1', { kind: 'meter', deviceId: 'd1' }),
    node('m2', 'root', 'Meter 2', { kind: 'meter', deviceId: 'd2' }),
  ],
  unassigned: [{ id: 'd9', name: 'Spare' }],
  retired: [{ id: 'd2', name: 'Meter 2' }],
} as unknown as HierarchyResponse;

const doc = (over: Record<string, unknown>) =>
  AlarmViewDocSchema.parse({ schemaVersion: 1, view: 'recent', ...over });

describe('toolbarToDoc', () => {
  it('stores period, priority, category, kind, search, sources and a non-default page size', () => {
    const d = toolbarToDoc(
      page('history'),
      tb({
        priority: ['high'],
        category: 'diagnostics',
        kind: 'comm_loss',
        q: ' feeder ',
        period: 'last_7d',
        pageSize: 25,
        deviceIds: ['d1'],
      }),
      ['m1'],
    )!;
    expect(d).toMatchObject({
      view: 'recent',
      priority: ['high'],
      category: ['diagnostics'],
      kind: ['comm_loss'],
      q: 'feeder',
      period: 'last_7d',
      pageSize: 25,
      deviceIds: ['d1'],
      nodeId: 'm1',
    });
  });
  it('leaves the page size out when it is the default', () => {
    const d = toolbarToDoc(page('active'), tb(), [])!;
    expect(d.view).toBe('active');
    expect(d.pageSize).toBeUndefined();
    expect(d.deviceIds).toEqual([]);
    expect(d.nodeId).toBeNull();
  });
  it('only list pages with a filter can be saved', () => {
    expect(canSaveView(page('priority'))).toBe(false);
    expect(canSaveView(page('events'))).toBe(false);
    expect(check(page('priority'), tb(), []).ok).toBe(false);
  });
  it('refuses a filter that matches no meters instead of widening it to the whole site', () => {
    // Two or more empty nodes picked: the toolbar holds the no-match marker and no single node.
    const two = check(page('active'), tb({ deviceIds: [NO_DEVICE] }), ['e1', 'e2']);
    expect(two).toEqual({ ok: false, reason: NO_METERS_REASON });
    // A saved view whose meters are all retired, opened and saved again.
    const loaded = docToState(doc({ deviceIds: ['d2'] }), h);
    expect(check(page('history'), loaded.toolbar, loaded.sourceIds)).toEqual({
      ok: false,
      reason: NO_METERS_REASON,
    });
    // Sources picked before the hierarchy had loaded: no device ids yet.
    expect(check(page('active'), tb({ deviceIds: [] }), ['m1'])).toEqual({
      ok: false,
      reason: NO_METERS_REASON,
    });
    expect(check(page('active'), tb({ deviceIds: [NO_DEVICE] }), [])).toEqual({
      ok: false,
      reason: NO_METERS_REASON,
    });
  });
  it('refuses more than 50 meters with a specific reason and drops none', () => {
    const many = Array.from({ length: 51 }, (_, i) => `d${i}`);
    expect(check(page('active'), tb({ deviceIds: many }), ['root'])).toEqual({
      ok: false,
      reason: TOO_MANY_REASON,
    });
    const fifty = many.slice(0, 50);
    expect(toolbarToDoc(page('active'), tb({ deviceIds: fifty }), ['root'])!.deviceIds).toEqual(
      fifty,
    );
  });
});

describe('docToState', () => {
  it('round trips the filter', () => {
    const t = tb({
      priority: ['medium'],
      q: 'x',
      period: 'this_week',
      pageSize: 50,
      deviceIds: ['d1'],
    });
    const s = docToState(toolbarToDoc(page('history'), t, ['m1'])!, h);
    expect(s.toolbar).toEqual({ ...t, kind: '', category: '' });
    expect(s.sourceIds).toEqual(['m1']);
    expect(s.notes).toEqual([]);
  });
  it('drops a retired meter with a visible note', () => {
    const s = docToState(doc({ deviceIds: ['d1', 'd2'] }), h);
    expect(s.toolbar.deviceIds).toEqual(['d1']);
    expect(s.notes.join(' ')).toMatch(/Meter 2: retired meter, not shown and not counted/);
  });
  it('a removed meter is dropped and named', () => {
    const s = docToState(doc({ deviceIds: ['d1', 'gone'] }), h);
    expect(s.toolbar.deviceIds).toEqual(['d1']);
    expect(s.notes.join(' ')).toMatch(/gone: this meter no longer exists/);
  });
  it('a view whose sources are all gone matches nothing, never everything', () => {
    const s = docToState(doc({ deviceIds: ['d2'] }), h);
    expect(s.toolbar.deviceIds).toEqual([NO_DEVICE]);
    expect(s.notes.join(' ')).toMatch(/no alarms are listed/);
  });
  it('a node source resolves to its live meters only', () => {
    const s = docToState(doc({ nodeId: 'root' }), h);
    expect(s.toolbar.deviceIds).toEqual(['d1']);
    expect(s.sourceIds).toEqual(['root']);
  });
  it('a removed node matches nothing and says so', () => {
    const s = docToState(doc({ nodeId: 'zzz' }), h);
    expect(s.toolbar.deviceIds).toEqual([NO_DEVICE]);
    expect(s.notes.join(' ')).toMatch(/no longer exists/);
  });
  it('waits on "nothing" while the hierarchy is unknown', () => {
    expect(docToState(doc({ deviceIds: ['d1'] }), undefined).toolbar.deviceIds).toEqual([
      NO_DEVICE,
    ]);
  });
  it('names settings the toolbar cannot show instead of dropping them silently', () => {
    const s = docToState(
      doc({
        kind: ['comm_loss', 'stale'],
        category: ['diagnostics', 'energy'],
        shelved: 'include',
        pageSize: 30,
      }),
      h,
    );
    expect(s.toolbar.kind).toBe('comm_loss,stale');
    expect(s.notes).toHaveLength(4);
  });
  it('a view with no sources applies no source filter', () => {
    expect(docToState(doc({}), h).toolbar.deviceIds).toEqual([]);
  });
});

describe('Save view keeps the Shelved chip (L5.1)', () => {
  it('stores shelved "only" while the chip is on, and "exclude" otherwise', () => {
    expect(toolbarToDoc(page('active'), tb({ shelvedOnly: true }), [])!.shelved).toBe('only');
    expect(toolbarToDoc(page('active'), tb(), [])!.shelved).toBe('exclude');
  });
  it('a stored "only" turns the chip on again, without a note', () => {
    const s = docToState(doc({ shelved: 'only' }), h);
    expect(s.toolbar.shelvedOnly).toBe(true);
    expect(s.notes).toEqual([]);
    expect(docToState(doc({}), h).toolbar.shelvedOnly).toBeUndefined();
  });
});

describe('pageOfView', () => {
  it('maps the views that have a list page, and refuses the others', () => {
    expect(pageOfView('active')?.id).toBe('active');
    expect(pageOfView('unacked')?.id).toBe('unacked');
    expect(pageOfView('recent')?.id).toBe('history');
    expect(pageOfView('all')).toBeNull();
    expect(pageOfView('system_health')).toBeNull();
  });
});

describe('toolbar values always fit the doc', () => {
  it('every kind, category and priority chip the toolbar offers is storable', async () => {
    const { KIND_FILTER_KEYS, CATEGORY_LABELS, CHIP_PRIORITIES } = await import('../model');
    for (const kind of KIND_FILTER_KEYS)
      expect(toolbarToDoc(page('history'), tb({ kind }), [])).not.toBeNull();
    for (const category of Object.keys(CATEGORY_LABELS))
      expect(toolbarToDoc(page('history'), tb({ category }), [])).not.toBeNull();
    expect(
      toolbarToDoc(page('history'), tb({ priority: [...CHIP_PRIORITIES] }), []),
    ).not.toBeNull();
  });
});
