import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bumpMockHierarchyRevision } from '@/shared/api/mock/handlers/hierarchy';
import { backend, wrap } from '../testBackend';
import { HierarchyPage } from './HierarchyPage';

vi.setConfig({ testTimeout: 15_000 });
beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('a restore refused because someone else saved first (409)', () => {
  it('says so in plain words, shows the newer revision and stays usable', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    const tree = await screen.findByRole('tree', { name: 'Hierarchy' });
    const production = within(tree).getByRole('treeitem', {
      name: (_, el) => el.querySelector('.q-hed-name')?.textContent === 'Production',
    });
    fireEvent.click(production);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Prod v2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved as revision 2.');

    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    const dlg = await screen.findByRole('dialog', { name: 'Revision history' });
    fireEvent.click(await within(dlg).findByRole('button', { name: 'Restore revision 1' }));
    bumpMockHierarchyRevision('other.engineer');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Confirm restore of revision 1' }));

    const alert = await within(dlg).findByRole('alert');
    expect(alert).toHaveTextContent(
      'Someone else changed this hierarchy, so nothing was restored. Reload the page to see the latest version, then try again.',
    );
    expect(dlg).not.toHaveTextContent('If-Match');
    await waitFor(() => expect(dlg).toHaveTextContent('Revision 3'));
    expect(within(dlg).getByRole('button', { name: 'View revision 1' })).toBeEnabled();
    expect(within(dlg).getByRole('button', { name: 'Close' })).toBeEnabled();
  });
});
