import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TODAY_GAP, twoPlaces } from './pfPlaces.fixtures';
import { NOW, device, gadgetDoc, renderGadget, stubApi } from './test-utils';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Power factor card with a place left out', () => {
  it('names the place and says that the figures cover only the used part', async () => {
    stubApi({
      '/sites': () => [{ id: 's1', name: 'Site' }],
      '/devices': () => [device('a', 'Feeder A'), device('b', 'Feeder B')],
      '/energy/nodes': (u) => twoPlaces(u, TODAY_GAP),
    });
    renderGadget(
      gadgetDoc({
        type: 'power_factor',
        title: 'Power factor',
        sources: [
          { kind: 'device', id: 'a' },
          { kind: 'device', id: 'b' },
        ],
        measurement: 'e_act_del',
      }),
    );
    expect(
      await screen.findByText(
        'Feeder A left out in 4 of 11 intervals: the old meter does not measure reactive energy. The figures here cover only the used part.',
      ),
    ).toBeInTheDocument();
  });
});
