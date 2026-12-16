import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const health = vi.hoisted(() => ({
  data: undefined as undefined | { pct: number | null; collecting?: boolean },
}));
vi.mock('@/shared/api/queries', () => ({ useDataHealth: () => health }));

import { DataHealthLive } from './HeaderParts';

describe('DataHealthLive (top bar pill)', () => {
  it('new install: "Collecting data", not a percentage; the status region says the state', () => {
    health.data = { pct: null, collecting: true };
    render(<DataHealthLive />);
    expect(screen.getByText('Collecting data')).toBeInTheDocument();
    expect(screen.getByRole('status').textContent).toBe('Data health: collecting data');
    expect(screen.queryByText(/%/)).toBeNull();
  });
  it('a measured value shows the percentage; the region says only good / reduced / low', () => {
    health.data = { pct: 92.4 };
    const { rerender } = render(<DataHealthLive />);
    expect(screen.getByText('92%')).toBeInTheDocument();
    expect(screen.getByRole('status').textContent).toBe('Data health: reduced');
    health.data = { pct: 91.1 }; // another percentage in the same state: the spoken text does not change
    rerender(<DataHealthLive />);
    expect(screen.getByText('91%')).toBeInTheDocument();
    expect(screen.getByRole('status').textContent).toBe('Data health: reduced');
    health.data = { pct: 99 };
    rerender(<DataHealthLive />);
    expect(screen.getByRole('status').textContent).toBe('Data health: good');
    health.data = { pct: 40 };
    rerender(<DataHealthLive />);
    expect(screen.getByRole('status').textContent).toBe('Data health: low');
  });
  it('no answer yet: "unknown", never 0%', () => {
    health.data = undefined;
    render(<DataHealthLive />);
    expect(screen.getByText('unknown')).toBeInTheDocument();
    expect(screen.getByRole('status').textContent).toBe('Data health: unknown');
  });
});
