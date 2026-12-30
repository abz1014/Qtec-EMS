import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OneLineEntry } from './OneLineEntry';

const T = Date.parse('2026-12-29T08:00:00Z');

const page = vi.hoisted(() => ({
  data: {} as Record<string, unknown>,
  redraw: () => {},
  /** How often a CSV row was built (the diagram is stubbed, so only the CSV asks for plate data). */
  rows: 0,
  files: [] as { name: string; text: string }[],
}));

// the printed line asks for the site by itself; it is tested in oneline/PrintLine.test.tsx
vi.mock('./oneline/PrintLine', () => ({ PrintLine: () => null }));
vi.mock('./oneline/useOneLineData', async () => {
  const { useReducer } = await import('react');
  return {
    useOneLineData: () => {
      const [, redraw] = useReducer((n: number) => n + 1, 0);
      page.redraw = redraw;
      return page.data;
    },
  };
});
vi.mock('./oneline/OneLine', () => ({ OneLine: () => <div data-testid="diagram" /> }));
vi.mock('./oneline/plate', async (original) => {
  const real = await original<typeof import('./oneline/plate')>();
  return {
    ...real,
    plateData: (...args: Parameters<typeof real.plateData>) => {
      page.rows += 1;
      return real.plateData(...args);
    },
  };
});
vi.mock('@/shared/api/shiftEnergy', () => ({
  useShiftEnergy: () => ({
    shift: null,
    byDevice: new Map([['m1', { kwh: 42, coverage: 1, partial: false }]]),
    state: 'ready',
  }),
}));
vi.mock('@/features/dashboards/gadgets/csv', async (original) => ({
  ...(await original<typeof import('@/features/dashboards/gadgets/csv')>()),
  downloadCsv: (name: string, text: string) => page.files.push({ name, text }),
}));

const live = (kw: number) =>
  new Map([['m1', { online: true, lastSeen: new Date(T).toISOString(), kw, vll: 400, iAvg: 5 }]]);

const show = () =>
  render(
    <MemoryRouter>
      <OneLineEntry />
    </MemoryRouter>,
  );
const update = (kw: number) =>
  act(() => {
    page.data = { ...page.data, live: live(kw) };
    page.redraw();
  });
const exportEntry = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Gadget menu' }));
  return screen.getByRole('menuitem', { name: 'Export CSV' });
};
const file = (kw: string) => ({
  name: 'one-line-diagram.csv',
  text: `Meter,Name,kW,V L-L,A,kWh this shift\r\nm1,Main,${kw},400.0,5.0,42.0\r\n`,
});

describe('OneLineEntry CSV', () => {
  beforeEach(() => {
    page.rows = 0;
    page.files.length = 0;
    page.data = {
      model: { empty: false, meterDeviceIds: ['m1'] },
      live: live(10),
      badges: new Map(),
      shelved: new Map(),
      names: new Map([['m1', 'Main']]),
      voltageAlarms: [],
      screenStale: false,
      tempC: null,
      siteId: 's',
      loading: false,
      error: false,
    };
  });

  it('builds no CSV row while live values come in', () => {
    show();
    update(11);
    update(12);
    expect(page.rows).toBe(0);
  });

  it('exports the figures of the moment of the click', () => {
    show();
    update(11);
    fireEvent.click(exportEntry());
    update(12);
    fireEvent.click(exportEntry());
    expect(page.files).toEqual([file('11.0'), file('12.0')]);
    // one row per export
    expect(page.rows).toBe(2);
  });

  it('has no old kW, voltage, current or energy while the screen is not updating', () => {
    page.data = { ...page.data, screenStale: true };
    show();
    fireEvent.click(exportEntry());
    expect(page.files).toEqual([
      {
        name: 'one-line-diagram.csv',
        text: 'Meter,Name,kW,V L-L,A,kWh this shift\r\nm1,Main,,,,\r\n',
      },
    ]);
  });

  it('keeps the table of the maximized card current and downloadable', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('cell', { name: '10.0' })).toBeTruthy();
    update(13);
    expect(within(dialog).getByRole('cell', { name: '13.0' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Download CSV' }));
    expect(page.files).toEqual([file('13.0')]);
  });
});
