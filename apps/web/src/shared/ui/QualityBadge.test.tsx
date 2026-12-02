import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { QualityBadge } from './QualityBadge';
import { MetricTile } from './MetricTile';
import { fmtKw } from '../lib/format';

describe('QualityBadge', () => {
  it('hides good quality by default and shows it on request', () => {
    const { container, rerender } = render(<QualityBadge quality={0} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<QualityBadge quality={0} hideGood={false} />);
    expect(screen.getByText('Good')).toBeInTheDocument();
  });
  it.each([
    [1, 'Stale'],
    [2, 'Comm fail'],
    [3, 'Bad value'],
    [4, 'Config error'],
  ])('labels quality %i as %s with a text reason (not colour only)', (q, label) => {
    render(<QualityBadge quality={q} />);
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByTitle(/./)).toBeInTheDocument();
  });
});

describe('MetricTile', () => {
  it('shows an em dash and the reason for a bad value, never 0', () => {
    render(<MetricTile label="Power" value={0} quality={3} format={fmtKw} />);
    expect(screen.getByLabelText('no value')).toHaveTextContent('—');
    expect(screen.getByText('Meter returned an invalid value')).toBeInTheDocument();
    expect(screen.queryByText('0.0')).not.toBeInTheDocument();
  });
  it('shows an em dash for null even with good quality', () => {
    render(<MetricTile label="Power" value={null} quality={0} format={fmtKw} />);
    expect(screen.getByLabelText('no value')).toBeInTheDocument();
  });
  it('renders a good value with its unit', () => {
    render(<MetricTile label="Power" value={12.5} quality={0} format={fmtKw} />);
    expect(screen.getByText('12.5')).toBeInTheDocument();
    expect(screen.getByText(/kW/)).toBeInTheDocument();
  });
  it('honours unavailableReason (offline meter)', () => {
    render(
      <MetricTile
        label="Power"
        value={5}
        quality={0}
        format={fmtKw}
        unavailableReason="Meter offline"
      />,
    );
    expect(screen.getByText('Meter offline')).toBeInTheDocument();
  });
});
