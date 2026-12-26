import { fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TODAY_GAP, twoPlaces } from './pfPlaces.fixtures';
import { NOW, device, gadgetDoc, renderGadget, stubApi } from './test-utils';

const downloads = vi.hoisted(() => ({ csv: [] as string[] }));
vi.mock('./csv', async (orig) => ({
  ...(await orig<typeof import('./csv')>()),
  downloadCsv: (_name: string, csv: string) => downloads.csv.push(csv),
}));

const NOTE =
  'Feeder A left out in 4 of 11 intervals: the old meter does not measure reactive energy. The figures here cover only the used part.';
const card = () =>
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
const routes = (energy: (u: URL) => unknown) => ({
  '/sites': () => [{ id: 's1', name: 'Site' }],
  '/devices': () => [device('a', 'Feeder A'), device('b', 'Feeder B')],
  '/energy/nodes': energy,
});

beforeEach(() => {
  downloads.csv.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Power factor card with a place left out', () => {
  it('names the place and says that the figures cover only the used part', async () => {
    stubApi(routes((u) => twoPlaces(u, TODAY_GAP)));
    card();
    expect(await screen.findByText(NOTE)).toBeInTheDocument();
  });

  it('CSV: the full energies, the used ones in columns of their own, and the note', async () => {
    stubApi(routes((u) => twoPlaces(u, TODAY_GAP)));
    card();
    await screen.findByText(NOTE);
    fireEvent.click(screen.getByRole('button', { name: 'Power factor actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export CSV' }));
    const lines = downloads.csv[0]!.split('\r\n');
    expect(lines[0]).toBe(
      'Power factor,Active (kWh),Reactive (kvarh),Intervals used,Intervals,Active used for power factor (kWh),Reactive used for power factor (kvarh)',
    );
    expect(lines[1]!.split(',').slice(1)).toEqual(['220', '42', '11', '11', '188', '42']);
    expect(lines[2]).toContain(NOTE);
  });

  it('CSV: the reactive column keeps what the other places measured while one is left out', async () => {
    stubApi(
      routes((u) =>
        twoPlaces(u, TODAY_GAP, (_t, id, reactive) =>
          id === 'b' ? (reactive ? 3000 : 12_000) : reactive ? 6000 : 8000,
        ),
      ),
    );
    card();
    await screen.findByText(NOTE);
    fireEvent.click(screen.getByRole('button', { name: 'Power factor actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export CSV' }));
    // B alone for 4 hours (3 kvarh), both for 7 (9 kvarh)
    expect(downloads.csv[0]!.split('\r\n')[1]!.split(',')[2]).toBe('75');
  });

  it('with no figure: no "No communication" for a meter that communicates, and no word about a used part', async () => {
    // B has no readings and A is left out until the change, which is the whole of the data
    stubApi(
      routes((u) =>
        twoPlaces(u, [{ from: 0, to: NOW + 86_400_000 }], (_t, id, reactive) =>
          id === 'b' || reactive ? null : 8000,
        ),
      ),
    );
    card();
    expect(
      await screen.findByText(
        'Feeder A left out in 11 of 11 intervals: the old meter does not measure reactive energy.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('No reading')).toBeInTheDocument();
    expect(screen.queryByText('No communication')).not.toBeInTheDocument();
  });
});
