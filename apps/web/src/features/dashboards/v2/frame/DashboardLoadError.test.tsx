import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@/shared/api/client';
import { DashboardLoadError } from './DashboardFrame';

describe('DashboardLoadError', () => {
  it.each([
    ['a network TypeError', new TypeError('Failed to fetch')],
    ['an ApiError(503)', new ApiError(503, null, 'down')],
  ])('%s says the server cannot be reached', (_n, error) => {
    render(<DashboardLoadError error={error} />);
    expect(screen.getByText('Cannot reach the server, retrying')).toBeInTheDocument();
  });
  it('an ApiError(404) says the dashboard was not found', () => {
    render(<DashboardLoadError error={new ApiError(404, null, 'nope')} />);
    expect(screen.getByText('Dashboard not found')).toBeInTheDocument();
  });
});
