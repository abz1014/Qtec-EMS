import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const health = vi.hoisted(() => ({
  data: undefined as undefined | { pct: number | null; collecting?: boolean },
}));
vi.mock('@/shared/api/queries', () => ({ useDataHealth: () => health }));

import { DataHealthLive } from './HeaderParts';

describe('DataHealthLive (top bar pill)', () => {
  it('new install: "Collecting data", not a percentage, in a status region', () => {
    health.data = { pct: null, collecting: true };
    render(<DataHealthLive />);
    expect(screen.getAllByText('Collecting data').length).toBeGreaterThan(0);
    expect(screen.getByRole('status').textContent).toBe('Data collection status: Collecting data');
    expect(screen.queryByText(/%/)).toBeNull();
  });
  it('a measured value shows the percentage', () => {
    health.data = { pct: 92.4 };
    render(<DataHealthLive />);
    expect(screen.getByText('92%')).toBeInTheDocument();
    expect(screen.getByRole('status').textContent).toBe('Data collection status: 92%');
  });
  it('no answer yet (or nothing to measure): a dash-style "unknown", never 0%', () => {
    health.data = undefined;
    render(<DataHealthLive />);
    expect(screen.getByText('unknown')).toBeInTheDocument();
    expect(screen.getByRole('status').textContent).toBe('Data collection status: unknown');
  });
});
