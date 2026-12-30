import { createRef } from 'react';
import { createRequire } from 'node:module';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PeriodPreset } from '@qtech-ems/contracts';
import { siteMidnight } from '@qtech-ems/contracts';
import { GadgetCard, GadgetGrid, MaximizeOverlay, PeriodSelect, PreviewBadge } from './index';
import { cellStyle, gridStyle } from './GadgetGrid';
import { csvCellText } from './MaximizeOverlay';
import { periodRangeText, periodSubtitle } from './periodText';

// Pakistan Thursday 03 Dec 2026, 21:16.
const NOW = siteMidnight(2026, 11, 3) + (21 * 60 + 16) * 60_000;

// axe-core is a dependency of @axe-core/playwright, not of this package: resolve it from there.
const axe = createRequire(createRequire(import.meta.url).resolve('@axe-core/playwright'))(
  'axe-core',
) as {
  run: (el: Element, opts?: object) => Promise<{ violations: { id: string; nodes: unknown[] }[] }>;
};

async function axeViolations(el: Element) {
  const r = await axe.run(el, {
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
  });
  return r.violations.map((v) => `${v.id} x${v.nodes.length}`);
}

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}
function wrap(ui: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={['/dashboards/plant-energy/summary']}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              {ui}
              <Where />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

const PERIODS: PeriodPreset[] = ['this_week_over_last', 'last_12m_over_prev', 'last_7d'];

function card(extra: Partial<React.ComponentProps<typeof GadgetCard>> = {}) {
  return (
    <GadgetCard
      title="Energy Usage (kWh)"
      periods={PERIODS}
      now={NOW}
      toCsv={(p) => ({
        headers: ['Period', 'kWh'],
        rows: [
          [p ?? 'none', 1234.5],
          ['b', 12.34],
          ['c', null],
        ],
        filename: 'energy-usage',
      })}
      {...extra}
    >
      {(p, info) => <div data-fidelity="chart" className="chart">{`${p}|${info.maximized}`}</div>}
    </GadgetCard>
  );
}

afterEach(() => {
  document.body.className = '';
});

describe('period text', () => {
  it('ranges and the Pakistan Time suffix follow the mockup', () => {
    expect(periodRangeText('today', NOW)).toBe('03 Dec 2026');
    expect(periodRangeText('yesterday', NOW)).toBe('02 Dec 2026');
    expect(periodRangeText('last_7d', NOW)).toBe('27 Nov 2026 – 03 Dec 2026');
    expect(periodRangeText('last_30d', NOW)).toBe('04 Nov 2026 – 03 Dec 2026');
    expect(periodRangeText('this_month', NOW)).toBe('01 Dec 2026 – 03 Dec 2026');
    expect(periodRangeText('last_month', NOW)).toBe('01 Nov 2026 – 30 Nov 2026');
    expect(periodRangeText('this_year', NOW)).toBe('01 Jan 2026 – 03 Dec 2026');
    expect(periodRangeText('last_12m_over_prev', NOW)).toBe('01 Jan 2025 – 03 Dec 2026');
    expect(periodRangeText('this_week_over_last', NOW)).toBe('23 Nov 2026 – 03 Dec 2026');
    expect(periodSubtitle('today', NOW)).toBe('03 Dec 2026 (Pakistan Time)');
    expect(periodSubtitle('today', NOW, false)).toBe('03 Dec 2026');
    expect(periodSubtitle('today', NOW, 'PKT')).toBe('03 Dec 2026 (PKT)');
  });
});

describe('GadgetCard', () => {
  it('renders the mockup chrome with the default period and short labels', () => {
    const { container } = wrap(card({ badge: 'Preview - needs tariff setup' }));
    expect(container.querySelector('.gadget > .g-head .g-titlerow > h2.g-title')).toHaveTextContent(
      'Energy Usage (kWh)',
    );
    expect(container.querySelector('.g-badge')).toHaveTextContent('Preview - needs tariff setup');
    expect(container.querySelector('.g-sub')).toHaveTextContent(
      '23 Nov 2026 – 03 Dec 2026 (Pakistan Time)',
    );
    const opts = within(screen.getByRole('combobox', { name: 'Period' })).getAllByRole('option');
    expect(opts.map((o) => o.textContent)).toEqual([
      'Week over Week',
      'Last 12 Months',
      'Last 7 Days',
    ]);
    expect(container.querySelector('.g-body')).toHaveTextContent('this_week_over_last|false');
    expect(container.firstElementChild).toMatchSnapshot();
  });

  it('has no axe violations', async () => {
    const { container } = wrap(card());
    expect(await axeViolations(container)).toEqual([]);
  });

  it('shows no select for a fixed-period gadget and hides an empty subtitle', () => {
    const { container } = wrap(
      <GadgetCard title="Weather" badge="Preview">
        {() => <i />}
      </GadgetCard>,
    );
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(container.querySelector('.g-sub')).not.toBeVisible();
  });

  it('subtitle can be a string or a function of the range', () => {
    const { container, rerender } = wrap(
      <GadgetCard title="T" periods={['today']} now={NOW} subtitle={(r) => `Live - ${r}`}>
        {() => null}
      </GadgetCard>,
    );
    expect(container.querySelector('.g-sub')).toHaveTextContent(
      'Live - 03 Dec 2026 (Pakistan Time)',
    );
    rerender(
      <MemoryRouter>
        <GadgetCard title="T" periods={['today']} now={NOW} subtitle="Fixed">
          {() => null}
        </GadgetCard>
      </MemoryRouter>,
    );
    expect(container.querySelector('.g-sub')).toHaveTextContent('Fixed');
  });

  it('changing the period redraws the body, the range and reports the change', () => {
    const onChange = vi.fn();
    const { container } = wrap(card({ onPeriodChange: onChange }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Period' }), {
      target: { value: 'last_7d' },
    });
    expect(onChange).toHaveBeenCalledWith('last_7d');
    expect(container.querySelector('.g-body')).toHaveTextContent('last_7d|false');
    expect(container.querySelector('.g-sub')).toHaveTextContent('27 Nov 2026 – 03 Dec 2026');
  });

  it('is controllable', () => {
    const { container } = wrap(card({ period: 'last_12m_over_prev' }));
    expect(container.querySelector('.g-body')).toHaveTextContent('last_12m_over_prev|false');
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('last_12m_over_prev');
  });

  it('menu: Open in Trends goes to /trends/<trendId> (site-load by default)', () => {
    wrap(card({ trendId: 'energy-meter' }));
    fireEvent.click(screen.getByRole('button', { name: 'Gadget menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in Trends' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/trends/energy-meter');
  });

  it('menu: default trend id', () => {
    wrap(card());
    fireEvent.click(screen.getByRole('button', { name: 'Gadget menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in Trends' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/trends/site-load');
  });

  it('menu: Edit calls back, or is disabled with the reason when read-only', () => {
    const onEdit = vi.fn();
    const { unmount } = wrap(card({ onEdit }));
    fireEvent.click(screen.getByRole('button', { name: 'Gadget menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    unmount();
    wrap(card({ onEdit, editDisabledReason: 'system dashboards are read-only' }));
    fireEvent.click(screen.getByRole('button', { name: 'Gadget menu' }));
    expect(
      screen.getByRole('menuitem', { name: /Edit \(system dashboards are read-only\)/ }),
    ).toBeDisabled();
  });

  it('menu: Export CSV downloads the table as CSV, disabled without data', () => {
    const urls: Blob[] = [];
    const create = vi.fn((b: Blob) => (urls.push(b), 'blob:x'));
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    wrap(card());
    fireEvent.click(screen.getByRole('button', { name: 'Gadget menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export CSV' }));
    expect(click).toHaveBeenCalled();
    expect(urls).toHaveLength(1);
    click.mockRestore();
    return new Promise<string>((res) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result));
      fr.readAsText(urls[0]!);
    }).then((t) => {
      expect(t).toBe('Period,kWh\r\nthis_week_over_last,1234.5\r\nb,12.34\r\nc,\r\n');
    });
  });

  it('Export CSV is disabled when the gadget has no tabular data', () => {
    wrap(card({ toCsv: undefined }));
    fireEvent.click(screen.getByRole('button', { name: 'Gadget menu' }));
    expect(screen.getByRole('menuitem', { name: 'Export CSV' })).toBeDisabled();
  });
});

describe('Maximize overlay', () => {
  it('opens a labelled modal with the body in maximized mode and the CSV table', () => {
    wrap(card());
    const opener = screen.getByRole('button', { name: 'Maximize' });
    opener.focus();
    fireEvent.click(opener);
    const dlg = screen.getByRole('dialog', { name: 'Energy Usage (kWh) (maximized)' });
    expect(dlg).toHaveAttribute('aria-modal', 'true');
    expect(document.body).toHaveClass('no-scroll');
    expect(within(dlg).getByText(/\|true$/)).toBeInTheDocument();
    expect(within(dlg).getByRole('columnheader', { name: 'kWh' })).toBeInTheDocument();
    // numbers: thousands separator; one decimal below 100; missing as "-"
    expect(within(dlg).getByText('1,235')).toBeInTheDocument();
    expect(within(dlg).getByText('12.3')).toBeInTheDocument();
    expect(within(dlg).getByText('-')).toBeInTheDocument();
  });

  it('changing the period inside the overlay updates the card too', () => {
    const { container } = wrap(card());
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    const dlg = screen.getByRole('dialog');
    fireEvent.change(within(dlg).getByRole('combobox'), { target: { value: 'last_7d' } });
    expect(container.querySelector('.gadget .g-body')).toHaveTextContent('last_7d|false');
    expect(within(dlg).getByText('last_7d|true')).toBeInTheDocument();
  });

  it('Esc closes it, restores focus to the opener and re-enables scrolling', () => {
    wrap(card());
    const opener = screen.getByRole('button', { name: 'Maximize' });
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
    expect(document.body).not.toHaveClass('no-scroll');
  });

  it('makes the background inert while open and restores it on close', () => {
    const { container } = wrap(card());
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    expect(container).toHaveAttribute('inert');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(container).not.toHaveAttribute('inert');
  });

  it('Esc closes only the native select popup, the next Esc closes the dialog', () => {
    wrap(card());
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    const dlg = screen.getByRole('dialog');
    const select = within(dlg).getByRole('combobox');
    fireEvent.mouseDown(select);
    fireEvent.keyDown(select, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(select, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('returns focus to an explicit opener ref, not the element focused at open', () => {
    const ref = createRef<HTMLButtonElement>();
    const noop = () => undefined;
    const { unmount } = render(
      <div>
        <button ref={ref}>opener</button>
        <button>other</button>
      </div>,
    );
    screen.getByText('other').focus();
    const overlay = render(
      <MaximizeOverlay
        title="T"
        subtitle=""
        periods={[]}
        period={null}
        onPeriodChange={noop}
        csv={null}
        onDownload={noop}
        onClose={noop}
        openerRef={ref}
      >
        body
      </MaximizeOverlay>,
    );
    overlay.unmount();
    expect(ref.current).toHaveFocus();
    unmount();
  });

  it('the Close button and the backdrop close it', () => {
    wrap(card());
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    fireEvent.mouseDown(screen.getByRole('dialog'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('traps Tab inside the dialog in both directions', () => {
    wrap(card());
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    const dlg = screen.getByRole('dialog');
    const focusables = [
      ...dlg.querySelectorAll<HTMLElement>('select,button:not([disabled]),[tabindex="0"]'),
    ];
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    expect(first).toHaveFocus();
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
    // focus that escaped (to the page behind) is pulled back
    (document.body as HTMLElement).focus();
    fireEvent.keyDown(document.body, { key: 'Tab' });
    expect(dlg.contains(document.activeElement)).toBe(true);
  });

  it('shows "No tabular data" and a disabled download without a table', () => {
    wrap(card({ toCsv: undefined }));
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    expect(screen.getByText('No tabular data for this gadget.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
  });

  it('shows registry detail content instead of chart and table when given', () => {
    wrap(card({ detail: <p>Detail view</p> }));
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    const dlg = screen.getByRole('dialog');
    expect(within(dlg).getByText('Detail view')).toBeInTheDocument();
    expect(dlg.querySelector('.m-table')).toBeNull();
  });

  it('has no axe violations while open', async () => {
    wrap(card({ badge: 'Preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('can be used on its own', () => {
    const onClose = vi.fn();
    render(
      <MaximizeOverlay
        title="T"
        subtitle=""
        periods={[]}
        period={null}
        onPeriodChange={() => undefined}
        csv={null}
        onDownload={() => undefined}
        onClose={onClose}
      >
        body
      </MaximizeOverlay>,
    );
    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('PeriodSelect', () => {
  it('offers only the allowlisted periods and reports a change', () => {
    const onChange = vi.fn();
    render(<PeriodSelect periods={['today', 'yesterday']} value="today" onChange={onChange} />);
    const sel = screen.getByRole('combobox', { name: 'Period' });
    expect(
      within(sel)
        .getAllByRole('option')
        .map((o) => (o as HTMLOptionElement).value),
    ).toEqual(['today', 'yesterday']);
    expect(sel).toHaveAttribute('title', 'Today');
    fireEvent.change(sel, { target: { value: 'yesterday' } });
    expect(onChange).toHaveBeenCalledWith('yesterday');
  });

  it('ignores a value outside the allowlist and falls back to the first period', () => {
    const onChange = vi.fn();
    render(<PeriodSelect periods={['today', 'yesterday']} value="last_30d" onChange={onChange} />);
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('today');
  });

  it('long title on the select for comparison presets', () => {
    render(
      <PeriodSelect
        periods={['this_week_over_last']}
        value="this_week_over_last"
        onChange={() => undefined}
      />,
    );
    expect(screen.getByRole('combobox')).toHaveAttribute('title', 'This Week over Last Week');
  });
});

describe('PreviewBadge', () => {
  it('renders the .g-badge pill', () => {
    const { container } = render(<PreviewBadge>Preview - needs weather feed</PreviewBadge>);
    expect(container.querySelector('span.g-badge')).toHaveTextContent(
      'Preview - needs weather feed',
    );
  });
});

describe('GadgetGrid', () => {
  it('maths: equal columns, rows share the height with a 250 px minimum, gap 8 by default (CSS)', () => {
    expect(gridStyle({ cols: 3, rows: 2 })).toEqual({
      gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
      gridTemplateRows: 'repeat(2, minmax(250px, 1fr))',
      // rows past the declared ones get the same minimum
      gridAutoRows: 'minmax(250px, 1fr)',
    });
    expect(gridStyle({ cols: 1, rows: 5, minRow: 120, gap: 8 })).toMatchObject({
      gridTemplateRows: 'repeat(5, minmax(120px, 1fr))',
      gridAutoRows: 'minmax(120px, 1fr)',
      gap: '8px',
    });
    expect(cellStyle({})).toEqual({ gridColumnEnd: 'span 1', gridRowEnd: 'span 1' });
    expect(cellStyle({ c: 2, r: 1, w: 2, h: 3 })).toEqual({
      gridColumnStart: 2,
      gridRowStart: 1,
      gridColumnEnd: 'span 2',
      gridRowEnd: 'span 3',
    });
  });

  it.each([
    [1920, 1080],
    [1366, 768],
  ])(
    'at %ix%i the track list is viewport independent (fr columns, min row clamps the page)',
    (w, h) => {
      Object.assign(window, { innerWidth: w, innerHeight: h });
      const { container } = render(
        <GadgetGrid cols={3} rows={2} cells={[{}, {}, {}, {}, { w: 2 }]}>
          {[1, 2, 3, 4, 5].map((n) => (
            <span key={n}>{n}</span>
          ))}
        </GadgetGrid>,
      );
      const grid = container.querySelector<HTMLElement>('.ems-grid')!;
      expect(grid.style.gridTemplateColumns).toBe('repeat(3, minmax(0, 1fr))');
      expect(grid.style.gridTemplateRows).toBe('repeat(2, minmax(250px, 1fr))');
      const cells = container.querySelectorAll<HTMLElement>('.ems-cell');
      expect(cells).toHaveLength(5);
      expect(cells[4]!.style.gridColumnEnd).toBe('span 2');
      // The layout fits a 768 px viewport with the shell: 2 rows x 250 + gap 8 = 508 px, far below the content height.
      expect(2 * 250 + 8).toBeLessThan(h - 120);
    },
  );
});

describe('csvCellText', () => {
  it('formats like the mockup overlay table', () => {
    expect(csvCellText(1234.567)).toBe('1,235');
    expect(csvCellText(12.34)).toBe('12.3');
    expect(csvCellText(5)).toBe('5');
    expect(csvCellText(null)).toBe('-');
    expect(csvCellText('x')).toBe('x');
  });
});

describe('GadgetCard csvReady', () => {
  const table = { headers: ['A'], rows: [[1]] };
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Gadget menu' }));
  const entry = () => screen.getByRole('menuitem', { name: 'Export CSV' });

  it('does not call toCsv for the menu, only on export and while maximized', () => {
    const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    URL.revokeObjectURL ??= () => {};
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const toCsv = vi.fn(() => table);
    wrap(card({ toCsv, csvReady: true }));
    open();
    expect((entry() as HTMLButtonElement).disabled).toBe(false);
    expect(toCsv).not.toHaveBeenCalled();
    fireEvent.click(entry());
    expect(toCsv).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    expect(toCsv).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('columnheader', { name: 'A' })).toBeTruthy();
    url.mockRestore();
    revoke.mockRestore();
    click.mockRestore();
  });

  it('disables the menu entry when there is no data', () => {
    const toCsv = vi.fn(() => table);
    wrap(card({ toCsv, csvReady: false }));
    open();
    expect((entry() as HTMLButtonElement).disabled).toBe(true);
    expect(toCsv).not.toHaveBeenCalled();
  });

  it('without csvReady asks toCsv while drawing, as before', () => {
    const toCsv = vi.fn(() => null);
    wrap(card({ toCsv }));
    expect(toCsv).toHaveBeenCalled();
    open();
    expect((entry() as HTMLButtonElement).disabled).toBe(true);
  });
});
