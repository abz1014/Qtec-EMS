import { describe, expect, it } from 'vitest';
import { fromFeedersNote, type HierarchyResponse } from '@qtech-ems/contracts';
import { indexHierarchy } from '@/shared/hierarchy/model';
import { resolveSources } from '@/shared/hierarchy';
import { costSnapshot, withFeederNotes } from './useEnergyReport';

const node = (id: string, parentId: string | null, kind: string, isTotal = false) => ({
  id,
  parentId,
  kind,
  name: id,
  deviceId: kind === 'meter' ? id : null,
  isTotal,
});
/** Areas `one` (incomer `p` out) and `two` (never had one). */
const ix = indexHierarchy({
  nodes: [
    node('root', null, 'site'),
    node('one', 'root', 'area'),
    node('p', 'one', 'meter', true),
    node('a', 'one', 'meter'),
    node('two', 'root', 'area'),
    node('b', 'two', 'meter'),
  ],
  unassigned: [],
  retired: [{ id: 'p', name: 'p', enabled: false }],
} as unknown as HierarchyResponse);
/** The API's warnings are those of the whole site. */
const whole = ['Another note.', fromFeedersNote('one')];

describe('the notes of a report on screen (F-11)', () => {
  it('names only the areas behind its own figures, once', () => {
    expect(withFeederNotes(whole, resolveSources(['two'], ix), ix)).toEqual(['Another note.']);
    expect(withFeederNotes(whole, resolveSources(['root'], ix), ix)).toEqual([
      fromFeedersNote('one'),
      'Another note.',
    ]);
    expect(withFeederNotes(['Another note.'], resolveSources(['one'], ix), ix)).toEqual([
      fromFeedersNote('one'),
      'Another note.',
    ]);
  });
});

describe('the cost a run stores (F-11)', () => {
  it('stores none without an incomer, so a reopened run asks again; marks a cut one partial', () => {
    expect(costSnapshot({ state: 'noIncomer', note: 'why' }, 0)).toBeUndefined();
    expect(costSnapshot({ state: 'value', total: 5, note: '', money: ['why'] }, 0)).toMatchObject({
      totalPkr: 5,
      partial: true,
    });
  });
});
