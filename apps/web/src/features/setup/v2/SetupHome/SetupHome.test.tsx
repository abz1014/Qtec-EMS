import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '../../testBackend';
import { SetupHome } from './SetupHome';

afterEach(() => vi.unstubAllGlobals());

describe('SetupHome', () => {
  it('shows the four cards and the tiles with links; admin sees Audit and Users', async () => {
    wrap(backend('admin').qc, <SetupHome />);
    for (const t of ['Hierarchy', 'Limits and targets', 'Alarm rules', 'Users'])
      expect(await screen.findByRole('heading', { name: t })).toBeInTheDocument();
    const tiles = screen.getByRole('region', { name: 'More setup' });
    expect(within(tiles).getByRole('link', { name: /Tariff/ })).toHaveAttribute(
      'href',
      '/setup/tariff',
    );
    expect(within(tiles).getByRole('link', { name: /Weather location/ })).toHaveAttribute(
      'href',
      '/setup/weather',
    );
    expect(within(tiles).getByRole('link', { name: /Supply & transformer/ })).toHaveAttribute(
      'href',
      '/setup/hierarchy',
    );
    expect(within(tiles).getByRole('link', { name: /Audit/ })).toHaveAttribute(
      'href',
      '/setup/audit',
    );
    expect(within(tiles).getByRole('link', { name: /Security/ })).toHaveAttribute(
      'href',
      '/setup/security',
    );
    expect(within(tiles).getByRole('link', { name: /KPI inputs/ })).toHaveAttribute(
      'href',
      '/setup/kpi-inputs',
    );
    expect(within(tiles).queryAllByText('Preview - coming later')).toHaveLength(0);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Add user' })).toBeInTheDocument(),
    );
  });

  it('hides the Audit tile and the account list from an engineer', async () => {
    wrap(backend('engineer').qc, <SetupHome />);
    const tiles = await screen.findByRole('region', { name: 'More setup' });
    expect(within(tiles).queryByRole('link', { name: /Audit/ })).toBeNull();
    expect(within(tiles).queryByRole('link', { name: /Security/ })).toBeNull();
    expect(screen.getByText(/Only administrators can see and manage accounts/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add user' })).toBeNull();
  });

  it('shows Not set for tariff and weather when nothing is stored', async () => {
    wrap(backend('admin').qc, <SetupHome />);
    const tiles = await screen.findByRole('region', { name: 'More setup' });
    await waitFor(() =>
      expect(
        within(within(tiles).getByRole('link', { name: /Tariff/ })).getByText('Not set'),
      ).toBeInTheDocument(),
    );
  });
});
