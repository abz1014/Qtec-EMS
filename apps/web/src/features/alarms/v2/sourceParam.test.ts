import { describe, expect, it } from 'vitest';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { NO_DEVICE } from './model';
import { deviceFilterOfSources, parseSourceParam, sourceParamToSelection } from './sourceParam';

const h = testHierarchy();

describe('?source= of the Alarms pages (L5.1)', () => {
  it('reads a meter device id (the device page link) as that meter node', () => {
    expect(sourceParamToSelection(['d1'], h)).toEqual(['m1']);
    expect(deviceFilterOfSources(['m1'], h)).toEqual(['d1']);
  });
  it('reads an unassigned meter, a node id, and drops unknown words', () => {
    expect(sourceParamToSelection(['dx', 'a', 'nope'], h)).toEqual(['unassigned:dx', 'a']);
  });
  it('parses repeats and commas', () => {
    expect(parseSourceParam(['d1,d2', ' d1 ', ''])).toEqual(['d1', 'd2']);
  });
  it('no selection is the whole site: no device filter', () => {
    expect(deviceFilterOfSources([], h)).toEqual([]);
  });
  it('never sums an ancestor with its descendant', () => {
    expect(deviceFilterOfSources(['a', 'm1'], h)).toEqual(deviceFilterOfSources(['a'], h));
    expect(deviceFilterOfSources(['a', 'm1'], h)).toEqual(['d1', 'd2']);
  });
  it('a retired meter is never counted among several, and is read alone as the only selection', () => {
    expect(deviceFilterOfSources(['m1', 'm3'], h)).toEqual(['d1']);
    expect(deviceFilterOfSources(['m3'], h)).toEqual(['d3']);
    expect(sourceParamToSelection(['d3'], h)).toEqual(['m3']);
  });
  it('matches nothing, never everything, when no live meter is left or the hierarchy is unknown', () => {
    expect(deviceFilterOfSources(['gone'], h)).toEqual([NO_DEVICE]);
    expect(deviceFilterOfSources(['m1'], undefined)).toEqual([NO_DEVICE]);
  });
});
