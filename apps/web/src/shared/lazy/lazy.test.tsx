import { render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { RouteSkeleton } from '@/design';
import { lazyPage, prefetchRoute } from './index';

describe('lazyPage', () => {
  it('shows the accessible skeleton, then the page', async () => {
    const Page = lazyPage(async () => ({ Hello: () => <h1>Hello page</h1> }), 'Hello');
    render(
      <Suspense fallback={<RouteSkeleton />}>
        <Page />
      </Suspense>,
    );
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(await screen.findByRole('heading', { name: 'Hello page' })).toBeInTheDocument();
  });

  it('prefetches a registered path once, by prefix', () => {
    const load = vi.fn(async () => ({ X: () => null }));
    lazyPage(load, 'X', ['/prefetch-me']);
    prefetchRoute('/prefetch-me/child');
    prefetchRoute('/prefetch-me');
    prefetchRoute('/other');
    expect(load).toHaveBeenCalledTimes(1);
  });
});
