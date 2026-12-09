import { splitDevices } from './alarm-rules.preview';

describe('rule preview helpers', () => {
  it('splits meters into at most n batches of near equal size, in order', () => {
    expect(splitDevices(['a', 'b', 'c', 'd', 'e'], 2)).toEqual([
      ['a', 'b', 'c'],
      ['d', 'e'],
    ]);
    expect(splitDevices(['a'], 2)).toEqual([['a']]);
    expect(splitDevices([], 2)).toEqual([]);
    expect(splitDevices(['a', 'b'], 1)).toEqual([['a', 'b']]);
  });
});
