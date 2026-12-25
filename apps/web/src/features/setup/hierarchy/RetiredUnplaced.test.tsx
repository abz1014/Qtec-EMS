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
    fireEvent.click(
      await screen.findByRole('button', { name: 'Use last good reading for Old Chiller' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save date for Old Chiller' }));
    await waitFor(() => expect(loads()).toBeGreaterThan(before));
    await waitFor(() =>
      expect(screen.getByTestId('retired-date-mtr-9')).toHaveTextContent('Retired on'),
    );
  });
});
