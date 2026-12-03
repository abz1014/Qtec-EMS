import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/shared/api/client';
import { SitePicker } from './HeaderParts';

const renderPicker = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SitePicker />
    </QueryClientProvider>,
  );

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('SitePicker', () => {
  it('a single site is a plain label without a chevron or select', async () => {
    vi.spyOn(api, 'sites').mockResolvedValue([{ id: 's1', name: 'Only Plant' }]);
    const { container } = renderPicker();
    expect(await screen.findByText('Only Plant')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(container.querySelector('svg')).toBeNull();
  });

  it('several sites show a select with a chevron and switch the active site', async () => {
    vi.spyOn(api, 'sites').mockResolvedValue([
      { id: 's1', name: 'Plant One' },
      { id: 's2', name: 'Plant Two' },
    ]);
    const { container } = renderPicker();
    const select = await screen.findByRole('combobox', { name: 'Site' });
    expect(container.querySelector('svg')).not.toBeNull();
    expect(select).toHaveValue('s1');
    fireEvent.change(select, { target: { value: 's2' } });
    await waitFor(() => expect(select).toHaveValue('s2'));
    expect(localStorage.getItem('qtech-site')).toBe('s2');
  });
});
