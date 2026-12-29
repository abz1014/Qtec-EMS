import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '../testBackend';
import { HierarchyPage } from './HierarchyPage';

afterEach(() => vi.unstubAllGlobals());

describe('Setup warning (owner answer 88)', () => {
  it('names a retired meter that is not placed in the tree', async () => {
    const { qc } = backend('admin', (method, path) =>
      method === 'GET' && path === '/hierarchy'
        ? Response.json({
            siteId: 'site1',
            revision: 0,
            nodes: [
              {
                id: 'root',
                parentId: null,
                kind: 'site',
                name: 'Site',
                deviceId: null,
                isTotal: false,
                sortOrder: 0,
                path: '/root/',
                depth: 0,
              },
            ],
            unassigned: [],
            retired: [],
            retiredUnplaced: [{ id: 'mtr-99', name: 'Old meter', enabled: false }],
          })
        : undefined,
    );
    wrap(qc, <HierarchyPage />);
    expect(
      await screen.findByText('Retired meter not placed in the tree: Old meter'),
    ).toBeInTheDocument();
  });

  it('the mock site: the date can be set by hand, and the page is loaded again after saving', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <HierarchyPage />);
    expect(
      await screen.findByText('Retired meter not placed in the tree: Old Pump'),
    ).toBeInTheDocument();
    const loads = () => calls.filter((c) => c.method === 'GET' && c.path === '/hierarchy').length;
    const before = loads();
    const note = () => screen.getByTestId('retired-undated');
    // every retired meter without a date is named, placed or not
    expect(note()).toHaveTextContent(
      'No retirement date, so not counted in any total: Old Chiller, Old Pump.',
    );
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Use this time: last good reading for Old Chiller',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save date for Old Chiller' }));
    await waitFor(() => expect(loads()).toBeGreaterThan(before));
    await waitFor(() =>
      expect(screen.getByTestId('retired-date-mtr-9')).toHaveTextContent('Retired on'),
    );
    await waitFor(() => expect(note()).not.toHaveTextContent('Old Chiller'));
    expect(note()).toHaveTextContent('Old Pump');
  });

  it('names a retired meter with no date also when there is no tree yet', async () => {
    const { qc } = backend('admin', (_method, path) =>
      path === '/hierarchy'
        ? Response.json({
            siteId: 's1',
            revision: 0,
            nodes: [],
            unassigned: [],
            retired: [],
            retiredUnplaced: [
              { id: 'a', name: 'No date', enabled: false, retiredAt: null },
              { id: 'b', name: 'Dated', enabled: false, retiredAt: '2025-01-01T00:00:00.000Z' },
              { id: 'c', name: 'Dates not kept', enabled: false },
            ],
          })
        : undefined,
    );
    wrap(qc, <HierarchyPage />);
    expect(await screen.findByTestId('retired-undated')).toHaveTextContent(
      'No retirement date, so not counted in any total: No date.',
    );
    expect(screen.getByText('No hierarchy yet')).toBeInTheDocument();
  });
});
