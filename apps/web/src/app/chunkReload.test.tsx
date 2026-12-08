import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reloadOnPreloadError, RouteError } from './chunkReload';

afterEach(() => sessionStorage.clear());

describe('reloadOnPreloadError', () => {
  it('reloads once, then never again in the same tab', () => {
    const reload = vi.fn();
    const ev = () => ({ preventDefault: vi.fn() });
    const first = ev();
    expect(reloadOnPreloadError(first, reload)).toBe(true);
    expect(first.preventDefault).toHaveBeenCalled();
    expect(reloadOnPreloadError(ev(), reload)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('RouteError', () => {
  it('offers a reload instead of the router default page', async () => {
    const router = createMemoryRouter([
      {
        path: '/',
        element: null,
        loader: () => {
          throw new Error('Failed to fetch dynamically imported module');
        },
        errorElement: <RouteError />,
      },
    ]);
    render(<RouterProvider router={router} />);
    expect(await screen.findByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.getByText(/Failed to fetch/)).toBeTruthy();
  });
});
