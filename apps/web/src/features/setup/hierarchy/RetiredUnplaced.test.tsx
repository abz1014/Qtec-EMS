import { screen } from '@testing-library/react';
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
});
