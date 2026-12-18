import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DataHealthPill,
  dataHealthText,
  dataHealthStateWord,
  noDataText,
  NoDataHatch,
  QualityPill,
  QualityValue,
  isDisplayable,
  qualityMeta,
} from './index';

// "No data received since <time>" depends on how old the reading is, so the clock is pinned (15 min after it).
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-17T09:20:00Z'), toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('quality rules', () => {
  it('displayable only for good/stale with a finite number', () => {
    expect(isDisplayable(0, 1)).toBe(true);
    expect(isDisplayable(1, 0)).toBe(true);
    for (const q of [2, 3, 4, null, undefined, 9]) expect(isDisplayable(q, 5)).toBe(false);
    expect(isDisplayable(0, null)).toBe(false);
    expect(isDisplayable(0, NaN)).toBe(false);
    expect(isDisplayable(0, Infinity)).toBe(false);
  });
  it('unknown quality maps to comm fail', () => {
    expect(qualityMeta(null).code).toBe(2);
    expect(qualityMeta(99).code).toBe(2);
  });
});

describe('QualityValue', () => {
  it('good value renders number and unit', () => {
    render(<QualityValue value={12.5} quality={0} unit="kW" />);
    expect(screen.getByText('12.5')).toBeInTheDocument();
    expect(screen.getByText(/kW/)).toBeInTheDocument();
  });
  it('stale shows the value with a stale marker', () => {
    render(<QualityValue value={7} quality={1} staleMinutes={5} />);
    expect(screen.getByText('7')).toBeInTheDocument();
    expect(screen.getByText(/stale/)).toHaveTextContent('Last reading 5 min ago');
  });
  it.each([
    [2, 'No communication'],
    [3, 'Reading out of range — check meter'],
    [4, 'Not measured by this meter'],
  ])('quality %i never renders a number, shows dash + reason', (q, reason) => {
    const { container } = render(<QualityValue value={42} quality={q} />);
    expect(container).not.toHaveTextContent('42');
    expect(screen.getByLabelText('no value')).toHaveTextContent('—');
    expect(screen.getByText(reason)).toBeInTheDocument();
  });
  it('never renders 0 for bad quality with value 0', () => {
    const { container } = render(<QualityValue value={0} quality={3} />);
    expect(container.textContent).not.toMatch(/0/);
  });
  it('null value with good quality shows a dash', () => {
    render(<QualityValue value={null} quality={0} />);
    expect(screen.getByLabelText('no value')).toBeInTheDocument();
    expect(screen.getByText('No reading')).toBeInTheDocument();
  });
});

describe('QualityPill', () => {
  it.each([
    [0, 'ok', 'Good'],
    [1, 'warn', 'Stale'],
    [2, 'bad', 'No communication'],
    [3, 'bad', 'Out of range'],
    [4, 'nd', 'Not measured'],
  ])('quality %i has shape %s and text %s', (q, shape, text) => {
    const { container } = render(<QualityPill quality={q} />);
    expect(container.querySelector(`svg[data-shape="${shape}"]`)).not.toBeNull();
    expect(screen.getByText(text)).toBeInTheDocument();
  });
  it('hideGood hides a good pill', () => {
    const { container } = render(<QualityPill quality={0} hideGood />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('DataHealthPill / NoDataHatch', () => {
  it('shows percentage with a shape', () => {
    const { container } = render(<DataHealthPill ratio={0.92} />);
    expect(screen.getByText('92%')).toBeInTheDocument();
    expect(container.querySelector('svg[data-shape="warn"]')).not.toBeNull();
  });
  it('unknown ratio is no-data, not 0%', () => {
    const { container } = render(<DataHealthPill ratio={null} />);
    expect(screen.getByText('unknown')).toBeInTheDocument();
    expect(container.querySelector('svg[data-shape="nd"]')).not.toBeNull();
  });
  it('collecting shows "Collecting data", never 0% or a percentage', () => {
    const { container } = render(<DataHealthPill ratio={null} collecting />);
    expect(screen.getByText('Collecting data')).toBeInTheDocument();
    expect(screen.queryByText(/%/)).toBeNull();
    expect(container.querySelector('svg[data-shape="nd"]')).not.toBeNull();
  });
  it('no data: "No data received since <time>", cause in the tooltip, never "communication lost"', () => {
    const { container } = render(
      <DataHealthPill
        ratio={null}
        noData={{ since: '2026-12-17T09:05:00Z', message: 'Collector not connected (PC/network)' }}
      />,
    );
    expect(screen.getByText('No data received since 14:05')).toBeInTheDocument();
    expect(container.textContent?.toLowerCase()).not.toContain('communication lost');
    expect(
      container.querySelector('[title*="Collector not connected (PC/network)"]'),
    ).not.toBeNull();
  });
  it('no data since an earlier day: the pill shows the date with the time', () => {
    vi.setSystemTime(Date.parse('2026-12-19T09:20:00Z'));
    render(
      <DataHealthPill
        ratio={null}
        noData={{ since: '2026-12-17T09:05:00Z', message: 'Collector not connected (PC/network)' }}
      />,
    );
    expect(screen.getByText('No data received since 17 Dec, 14:05')).toBeInTheDocument();
  });
  it('a real percentage wins over a stale collecting flag', () => {
    render(<DataHealthPill ratio={0.5} collecting />);
    expect(screen.getByText('50%')).toBeInTheDocument();
  });
  it('dataHealthText covers collecting, percentage and unknown', () => {
    expect(dataHealthText(null, true)).toBe('Collecting data');
    expect(dataHealthStateWord(null, { collecting: true })).toBe('collecting data');
    const nd = { since: '2026-12-17T09:05:00Z', message: 'Collector not connected (PC/network)' };
    expect(dataHealthText(null, { noData: nd })).toBe('No data received since 14:05');
    expect(dataHealthStateWord(null, { noData: nd })).toBe(
      'no data, Collector not connected (PC/network)',
    );
    expect(
      noDataText(
        { since: '2026-12-17T09:05:00Z', message: '' },
        Date.parse('2026-12-20T00:00:00Z'),
      ),
    ).toBe('No data received since 17 Dec, 14:05');
    expect(noDataText({ since: 'bad', message: '' })).toBe('No data received');
    // a working site that stopped has a lowered percentage, but "no data" is what the user must see
    expect(dataHealthText(0.5, { noData: nd })).toBe('No data received since 14:05');
    expect(dataHealthStateWord(0.5, { noData: nd })).toBe(
      'no data, Collector not connected (PC/network)',
    );
    expect(dataHealthText(0.5, {})).toBe('50%');
    expect(dataHealthStateWord(0.99)).toBe('good');
    expect(dataHealthStateWord(0.9)).toBe('reduced');
    expect(dataHealthStateWord(0.5)).toBe('low');
    expect(dataHealthText(0.924)).toBe('92%');
    expect(dataHealthText(0)).toBe('0%');
    expect(dataHealthText(null)).toBe('unknown');
    expect(dataHealthText(undefined, false)).toBe('unknown');
  });
  it('hatch has an accessible label', () => {
    render(<NoDataHatch />);
    expect(screen.getByRole('img', { name: 'No data' })).toBeInTheDocument();
  });
});
