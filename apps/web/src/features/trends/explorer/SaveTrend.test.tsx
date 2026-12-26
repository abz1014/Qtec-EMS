import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { TrendDoc } from '@qtech-ems/contracts';

vi.mock('@/app/auth', () => ({ useAuth: () => ({ can: () => true }) }));
const { create, update } = vi.hoisted(() => ({
  create: vi.fn(() => new Promise(() => {})),
  update: vi.fn(() => new Promise(() => {})),
}));
vi.mock('@/shared/api/client', async (orig) => ({
  ...(await orig<typeof import('@/shared/api/client')>()),
  api: { createLibraryItem: create, updateLibraryItem: update },
}));

import { SaveTrend } from './SaveTrend';

const twice = (el: HTMLElement) =>
  act(async () => {
    fireEvent.click(el);
    fireEvent.click(el);
  });

describe('SaveTrend: a double click or a double Enter', () => {
  it('replaces the saved trend once', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <SaveTrend
            doc={{} as TrendDoc}
            disabledReason={null}
            editing={{ id: 't1', name: 'Night load', revision: 1 }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await twice(screen.getByRole('button', { name: 'Save changes' }));
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('stores one new trend', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <SaveTrend doc={{} as TrendDoc} disabledReason={null} editing={null} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save as trend' }));
    await twice(screen.getByRole('button', { name: 'Save' }));
    expect(create).toHaveBeenCalledTimes(1);
  });
});
