import { fireEvent, render, screen } from '@testing-library/react';
import { buildCoverage } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import { CoverageNote } from './CoverageNote';

const lost = (name: string) => ({ name, hasData: false, reason: 'communication_lost' as const });

describe('CoverageNote (F-10)', () => {
  it('renders nothing when every meter is covered', () => {
    const { container } = render(
      <CoverageNote coverage={buildCoverage([{ name: 'A', hasData: true, pct: 1 }])} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('names up to 3 meters with the short reason (owner answers 9, 11)', () => {
    render(<CoverageNote coverage={buildCoverage([{ name: 'A', hasData: true }, lost('B')])} />);
    expect(screen.getByTestId('coverage-note')).toHaveTextContent(
      'data from 1 of 2 meters (B: comm lost)',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says "+N more" above 3 and shows the full list on click (owner answer 9)', () => {
    render(
      <CoverageNote
        coverage={buildCoverage([
          { name: 'A', hasData: true },
          lost('B'),
          lost('C'),
          lost('D'),
          lost('E'),
        ])}
      />,
    );
    const btn = screen.getByRole('button', { name: /\+1 more/ });
    expect(btn).toHaveTextContent(
      'data from 1 of 5 meters (B: comm lost, C: comm lost, D: comm lost, +1 more)',
    );
    expect(screen.queryByTestId('coverage-note-full')).toBeNull();
    fireEvent.click(btn);
    expect(screen.getByTestId('coverage-note-full')).toHaveTextContent(
      'B: comm lost; C: comm lost; D: comm lost; E: comm lost',
    );
    fireEvent.click(btn);
    expect(screen.queryByTestId('coverage-note-full')).toBeNull();
  });

  it('missing and partly covered meters together: the button and "+N more" count both, the click lists the low ones too', () => {
    render(
      <CoverageNote
        coverage={buildCoverage([
          lost('A'),
          lost('B'),
          { name: 'C', hasData: true, pct: 0.92 },
          { name: 'D', hasData: true, pct: 0.93 },
        ])}
      />,
    );
    const btn = screen.getByRole('button', { name: /\+1 more/ });
    fireEvent.click(btn);
    expect(screen.getByTestId('coverage-note-full')).toHaveTextContent(
      'A: comm lost; B: comm lost; C: 92% of period; D: 93% of period',
    );
  });

  it('a partly covered meter is named with its share; only low meters say "incomplete data" (answers 18, 19)', () => {
    const { rerender } = render(
      <CoverageNote
        coverage={buildCoverage([
          { name: 'A', hasData: true, pct: 1 },
          { name: 'B', hasData: true, pct: 0.5 },
        ])}
      />,
    );
    expect(screen.getByTestId('coverage-note')).toHaveTextContent(
      'data from 1 of 2 meters (B: 50% of period)',
    );
    rerender(
      <CoverageNote
        coverage={buildCoverage([
          { name: 'A', hasData: true, pct: 1 },
          { name: 'B', hasData: true, pct: 0.93 },
        ])}
      />,
    );
    expect(screen.getByTestId('coverage-note')).toHaveTextContent(
      'incomplete data (B: 93% of period)',
    );
  });
});
