import { fireEvent, screen, waitFor, within, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bumpMockHierarchyRevision, mockHierarchy } from '@/shared/api/mock/handlers/hierarchy';
import { json } from '@/shared/api/mock/handlers/types';
import { backend, wrap } from '../testBackend';
import { HierarchyPage } from './HierarchyPage';

const REASON = 'Engineers can change this';

// The long tests (many clicks over a big tree) are slow on a busy machine: a stable, explicit limit.
vi.setConfig({ testTimeout: 15_000 });

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

const ready = async () => {
  await screen.findByRole('tree', { name: 'Hierarchy' });
  return screen.getByRole('tree', { name: 'Hierarchy' });
};
/** The tree row for a node name (the treeitem's own name also contains its kind and badges). */
const nodeName = (name: string) => (_: string, el: Element) =>
  el.querySelector('.q-hed-name')?.textContent === name;
const node = (name: string, scope: HTMLElement = screen.getByRole('tree', { name: 'Hierarchy' })) =>
  within(scope).getByRole('treeitem', { name: nodeName(name) });
const queryNode = (
  name: string,
  scope: HTMLElement = screen.getByRole('tree', { name: 'Hierarchy' }),
) => within(scope).queryByRole('treeitem', { name: nodeName(name) });
const block = (name: string) => node(name).closest('li')!;
const clickNode = (name: string) => fireEvent.click(node(name));
const btn = (name: string | RegExp) => screen.getByRole('button', { name });
const isOff = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

describe('role gating', () => {
  it.each(['operator', 'viewer'] as const)(
    '%s sees a read-only editor with the reason',
    async (role) => {
      wrap(backend(role).qc, <HierarchyPage />);
      await ready();
      expect(screen.getAllByRole('status')[0]).toHaveTextContent(REASON);
      for (const name of ['Add area', 'Add feeder', 'Save', 'Import JSON', 'Delete']) {
        expect(isOff(btn(name))).toBe(true);
      }
      expect(screen.getAllByText(REASON).length).toBeGreaterThan(0);
      expect(await screen.findByLabelText('Name')).toHaveAttribute('readonly');
      expect(isOff(btn('Export JSON'))).toBe(false);
      // clicking a disabled control changes nothing
      fireEvent.click(btn('Add area'));
      expect(within(screen.getByRole('tree')).queryByText('New area')).toBeNull();
    },
  );
});

describe('editing and saving', () => {
  it('engineer builds a tree and saves with If-Match', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <HierarchyPage />);
    await ready();
    expect(screen.getByText('Revision 1')).toBeInTheDocument();
    expect(isOff(btn('Save'))).toBe(true); // nothing changed yet

    fireEvent.click(btn('Add area'));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Packing hall' } });
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    fireEvent.click(btn('Add feeder')); // inside the new area
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Line 1' } });
    const place = screen.getAllByRole('button', { name: /^Place / })[0]!;
    const deviceName = place.getAttribute('aria-label')!.replace('Place ', '');
    fireEvent.click(place);
    expect(node(deviceName)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: `Place ${deviceName}` })).toBeNull(); // no longer unassigned

    fireEvent.click(btn('Save'));
    expect(await screen.findByText('Saved as revision 2.')).toBeInTheDocument();
    const put = calls.find((c) => c.method === 'PUT' && c.path === '/hierarchy')!;
    expect(put.headers.get('If-Match')).toBe('1');
    expect((put.body as { nodes: { name: string }[] }).nodes.map((n) => n.name)).toEqual(
      expect.arrayContaining(['Packing hall', 'Line 1', deviceName]),
    );
    expect(screen.getByText('Revision 2')).toBeInTheDocument();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('moves with the buttons and the keyboard, deletes with confirmation', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    const tree = await ready();
    clickNode('Utilities');
    const names = () =>
      within(tree)
        .getAllByRole('treeitem')
        .map((li) => li.querySelector('.q-hed-name')!.textContent);
    const before = names();
    expect(before.indexOf('Production')).toBeLessThan(before.indexOf('Utilities'));
    fireEvent.click(btn('Move up'));
    expect(names().indexOf('Utilities')).toBeLessThan(names().indexOf('Production'));
    fireEvent.keyDown(tree, { key: 'ArrowDown', altKey: true });
    expect(names()).toEqual(before);
    // keyboard selection and indent
    fireEvent.keyDown(tree, { key: 'ArrowRight', altKey: true }); // Utilities into Production (area in area)
    expect(node('Utilities')).toHaveAttribute('aria-level', '5');
    fireEvent.keyDown(tree, { key: 'ArrowLeft', altKey: true });
    expect(node('Utilities')).toHaveAttribute('aria-level', '4');

    fireEvent.click(btn('Delete')); // has children: confirm first
    const dlg = await screen.findByRole('dialog', { name: 'Delete node' });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Delete' }));
    expect(queryNode('Utilities')).toBeNull();
    // its meters are unassigned again
    expect(screen.getByRole('button', { name: 'Place HVAC Plant' })).toBeInTheDocument();
  });

  it('only one total meter per parent: the checkbox explains why it is off', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    await ready();
    clickNode('Transformer 1'); // the demo incomer sits under the transformer
    fireEvent.click(btn('Place Workshop')); // goes inside the selected transformer, which has a total
    expect(screen.getByLabelText(/Measures the total of/)).toBeDisabled();
    expect(screen.getByText('"Main Incomer" is already the total meter here')).toBeInTheDocument();
    clickNode('Main Incomer');
    const box = screen.getByLabelText(/Measures the total of/);
    expect(box).toBeChecked();
    expect(box).toBeEnabled();
    fireEvent.click(box); // untick, then the other meter can take over
    clickNode('Workshop');
    expect(screen.getByLabelText(/Measures the total of/)).toBeEnabled();
  });
});

const IMPORT_BAD = JSON.stringify({
  siteId: 'site1',
  nodes: [
    { id: 'site1', parentId: null, kind: 'site', name: 'Plant', deviceId: null },
    {
      id: 't1',
      parentId: 'site1',
      kind: 'meter',
      name: 'Meter A',
      deviceId: 'mtr-10',
      isTotal: true,
    },
    {
      id: 't2',
      parentId: 'site1',
      kind: 'meter',
      name: 'Meter B',
      deviceId: 'mtr-11',
      isTotal: true,
    },
    { id: 'x', parentId: 't1', kind: 'area', name: 'Inside a meter', deviceId: null },
  ],
});

async function openImport(text: string) {
  fireEvent.click(btn('Import JSON'));
  const dlg = await screen.findByRole('dialog', { name: 'Import hierarchy' });
  fireEvent.change(within(dlg).getByLabelText('Hierarchy JSON'), { target: { value: text } });
  fireEvent.click(within(dlg).getByRole('button', { name: 'Import' }));
  return dlg;
}

describe('validation display', () => {
  it('shows problems on the nodes they belong to and blocks Save', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    await ready();
    await openImport(IMPORT_BAD);
    const b = block('Meter B');
    expect(within(b).getByText(/more than one total meter/)).toBeInTheDocument();
    const x = block('Inside a meter');
    expect(within(x).getByText('A area cannot be placed under a meter')).toBeInTheDocument();
    expect(within(x).getByText('1 problem')).toBeInTheDocument();
    expect(isOff(btn('Save'))).toBe(true);
    expect(screen.getAllByText('Fix 2 problems first').length).toBeGreaterThan(0);
    // fixing it clears the problems
    clickNode('Inside a meter');
    fireEvent.click(btn('Delete'));
    clickNode('Meter B');
    fireEvent.click(screen.getByLabelText(/Measures the total of/));
    expect(screen.queryByText(/problems? to fix/)).toBeNull();
    expect(isOff(btn('Save'))).toBe(false);
  });

  it('blocks a blank name', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    await ready();
    clickNode('Production');
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: '  ' } });
    expect(screen.getAllByText('Name is required').length).toBeGreaterThan(0);
    expect(isOff(btn('Save'))).toBe(true);
  });

  it('maps a 422 from the server onto the node', async () => {
    const { qc } = backend('engineer', (method, path) =>
      method === 'PUT' && path === '/hierarchy'
        ? json(
            {
              statusCode: 422,
              error: 'Unprocessable Entity',
              message: 'invalid',
              details: {
                issues: [
                  {
                    code: 'unknown_device',
                    nodeId: 'util-m1',
                    message: 'Device "mtr-12" does not exist on this site',
                  },
                ],
              },
            },
            422,
          )
        : undefined,
    );
    wrap(qc, <HierarchyPage />);
    await ready();
    clickNode('Production');
    fireEvent.change(await screen.findByLabelText('Name'), {
      target: { value: 'Production hall' },
    });
    fireEvent.click(btn('Save'));
    await screen.findByText(/server rejected/);
    expect(
      within(block('HVAC Plant')).getByText('Device "mtr-12" does not exist on this site'),
    ).toBeInTheDocument();
    expect(screen.getByText(/server rejected/)).toBeInTheDocument();
    // editing clears the server's marks
    fireEvent.change(await screen.findByLabelText('Name'), {
      target: { value: 'Production hall 2' },
    });
    expect(screen.queryByText('Device "mtr-12" does not exist on this site')).toBeNull();
  });
});

describe('409 conflict', () => {
  const edit = async () => {
    clickNode('Production');
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Prod (mine)' } });
  };

  it('says so when the newer version was saved under the same name', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    await ready();
    await edit();
    bumpMockHierarchyRevision('engineer');
    fireEvent.click(btn('Save'));
    const alert = await screen.findByTestId('conflict');
    await waitFor(() =>
      expect(alert).toHaveTextContent(
        'A newer version was saved under your name. Your change may already be stored. Review the differences.',
      ),
    );
    expect(alert).not.toHaveTextContent('Someone else');
    expect(alert).not.toHaveTextContent('nothing was saved');
  });

  it('says who saved first, then reloads the latest', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    await ready();
    await edit();
    bumpMockHierarchyRevision('other.engineer');
    fireEvent.click(btn('Save'));
    const alert = await screen.findByTestId('conflict');
    expect(alert).toHaveTextContent('Someone else changed this hierarchy.');
    await waitFor(() => expect(alert).toHaveTextContent('Revision 2 was saved by other.engineer'));
    expect(alert).toHaveTextContent('You were editing revision 1, so nothing was saved.');

    fireEvent.click(within(alert).getByRole('button', { name: 'Review differences' }));
    await waitFor(() => expect(alert).toHaveTextContent('Changed differently: Prod (mine)'));

    fireEvent.click(within(alert).getByRole('button', { name: /Reload latest/ }));
    await waitFor(() => expect(screen.queryByTestId('conflict')).toBeNull());
    expect(screen.getByText('Revision 2')).toBeInTheDocument();
    expect(node('Production')).toBeInTheDocument();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('counts a change of supply type as a difference', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    await ready();
    clickNode('Utility Supply');
    fireEvent.change(await screen.findByLabelText('Supply type'), {
      target: { value: 'generator' },
    });
    bumpMockHierarchyRevision();
    fireEvent.click(btn('Save'));
    const alert = await screen.findByTestId('conflict');
    fireEvent.click(within(alert).getByRole('button', { name: 'Review differences' }));
    await waitFor(() => expect(alert).toHaveTextContent('Changed differently: Utility Supply'));
  });

  it('can keep my edits and overwrite on the new revision', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <HierarchyPage />);
    await ready();
    await edit();
    bumpMockHierarchyRevision();
    fireEvent.click(btn('Save'));
    const alert = await screen.findByTestId('conflict');
    fireEvent.click(within(alert).getByRole('button', { name: 'Keep my edits and overwrite' }));
    expect(screen.queryByTestId('conflict')).toBeNull();
    fireEvent.click(btn('Save'));
    expect(await screen.findByText('Saved as revision 3.')).toBeInTheDocument();
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts.map((c) => c.headers.get('If-Match'))).toEqual(['1', '2']);
  });
});

describe('import and export', () => {
  it('exports the current tree as JSON', async () => {
    const urls: Blob[] = [];
    URL.createObjectURL = (b: Blob | MediaSource) => {
      urls.push(b as Blob);
      return 'blob:x';
    };
    URL.revokeObjectURL = () => undefined;
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    wrap(backend('viewer').qc, <HierarchyPage />);
    await ready();
    fireEvent.click(btn('Export JSON'));
    expect(click).toHaveBeenCalled();
    const text = await new Promise<string>((res) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result));
      r.readAsText(urls[0]!);
    });
    const doc = JSON.parse(text);
    expect(doc.siteId).toBe('site1');
    expect(doc.nodes.map((n: { name: string }) => n.name)).toContain('Compressed Air');
    click.mockRestore();
  });

  it('imports valid JSON as unsaved edits and rejects junk', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    await ready();
    fireEvent.click(btn('Import JSON'));
    const dlg = await screen.findByRole('dialog', { name: 'Import hierarchy' });
    fireEvent.change(within(dlg).getByLabelText('Hierarchy JSON'), { target: { value: '{nope' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Import' }));
    expect(within(dlg).getByRole('alert')).toHaveTextContent('not valid JSON');
    fireEvent.change(within(dlg).getByLabelText('Hierarchy JSON'), {
      target: { value: '{"a":1}' },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Import' }));
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Not a hierarchy file');
    fireEvent.change(within(dlg).getByLabelText('Hierarchy JSON'), {
      target: {
        value: JSON.stringify({
          siteId: 'other-site',
          nodes: [
            { id: 'p', parentId: null, kind: 'site', name: 'Imported plant' },
            { id: 'w', parentId: 'p', kind: 'area', name: 'Workshop block' },
          ],
        }),
      },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Import' }));
    expect(node('Workshop block')).toBeInTheDocument();
    expect(queryNode('Production')).toBeNull();
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(screen.getByText(/exported from site "other-site"/)).toBeInTheDocument();
    // the meters are Unassigned again
    expect(screen.getByRole('button', { name: 'Place HVAC Plant' })).toBeInTheDocument();
  });
});

describe('Max kW settings of a meter', () => {
  it('keeps a typed, unsaved value while another node is looked at, and says so', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    await ready();
    clickNode('Main Incomer');
    fireEvent.change(await screen.findByLabelText('Max kW'), { target: { value: '90' } });
    expect(screen.getByText('Unsaved Max kW settings: Main Incomer')).toBeInTheDocument();
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
    clickNode('Production');
    expect(screen.queryByLabelText('Max kW')).toBeNull();
    expect(screen.getByText('Unsaved Max kW settings: Main Incomer')).toBeInTheDocument();
    clickNode('Main Incomer');
    expect(await screen.findByLabelText('Max kW')).toHaveValue('90');
    expect(screen.getByText('Not saved yet')).toBeInTheDocument();
  });
});

describe('supply, transformer, ratings and icons', () => {
  it('shows the supply type to a viewer but does not let them change it', async () => {
    wrap(backend('viewer').qc, <HierarchyPage />);
    await ready();
    clickNode('Utility Supply');
    expect(await screen.findByLabelText('Supply type')).toBeDisabled();
  });

  it('sends a changed supply type with the save', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <HierarchyPage />);
    await ready();
    clickNode('Utility Supply');
    fireEvent.change(await screen.findByLabelText('Supply type'), {
      target: { value: 'solar' },
    });
    fireEvent.click(btn('Save'));
    expect(await screen.findByText('Saved as revision 2.')).toBeInTheDocument();
    const put = calls.find((c) => c.method === 'PUT' && c.path === '/hierarchy')!;
    const sent = (put.body as { nodes: Record<string, unknown>[] }).nodes;
    expect(sent.find((x) => x.name === 'Utility Supply')).toMatchObject({ supplyType: 'solar' });
  });

  it('adds supply then transformer, sets ratings, saves, and keeps them', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <HierarchyPage />);
    await ready();
    // demo tree already has Utility Supply -> Transformer 1; add another chain under the root
    expect(isOff(btn('Add transformer'))).toBe(true); // a transformer cannot go inside a site
    fireEvent.click(btn('Add supply'));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Standby supply' } });
    fireEvent.change(await screen.findByLabelText('Rating (kV)'), { target: { value: '33' } });
    expect(screen.queryByLabelText('Rating (kVA)')).toBeNull(); // supply has no kVA
    fireEvent.click(btn('Add transformer'));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Standby TX' } });
    fireEvent.change(await screen.findByLabelText('Rating (kVA)'), { target: { value: '2000' } });
    expect(isOff(btn('Add area'))).toBe(false); // metered nodes hang under a transformer
    expect(isOff(btn('Add supply'))).toBe(true);
    fireEvent.click(btn('Save'));
    expect(await screen.findByText('Saved as revision 2.')).toBeInTheDocument();
    const put = calls.find((c) => c.method === 'PUT' && c.path === '/hierarchy')!;
    const sent = (put.body as { nodes: Record<string, unknown>[] }).nodes;
    expect(sent.find((x) => x.name === 'Standby supply')).toMatchObject({ ratingKv: 33 });
    expect(sent.find((x) => x.name === 'Standby TX')).toMatchObject({ ratingKva: 2000 });
    clickNode('Standby TX');
    expect(screen.getByLabelText('Rating (kVA)')).toHaveValue('2000');
    expect(within(block('Standby TX')).getByText('2000 kVA')).toBeInTheDocument();
  });

  it('shows a clear problem for a rating of zero and blocks saving', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    await ready();
    clickNode('Transformer 1');
    fireEvent.change(await screen.findByLabelText('Rating (kVA)'), { target: { value: '0' } });
    expect(screen.getAllByText('Rating (kVA) must be greater than 0').length).toBeGreaterThan(0);
    expect(isOff(btn('Save'))).toBe(true);
    fireEvent.change(await screen.findByLabelText('Rating (kVA)'), { target: { value: 'abc' } });
    expect(screen.getByText('Enter a number')).toBeInTheDocument();
  });

  it('bad rating text blocks Save with a reason and clears once fixed', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    await ready();
    clickNode('Transformer 1');
    fireEvent.change(await screen.findByLabelText('Name'), {
      target: { value: 'Transformer One' },
    }); // dirty
    expect(isOff(btn('Save'))).toBe(false);
    fireEvent.change(await screen.findByLabelText('Rating (kVA)'), { target: { value: '12x' } });
    expect(screen.getByText('Enter a number')).toBeInTheDocument();
    expect(isOff(btn('Save'))).toBe(true);
    expect(screen.getAllByText(/Fix the rating/).length).toBeGreaterThan(0);
    fireEvent.change(await screen.findByLabelText('Rating (kVA)'), { target: { value: '1250' } });
    expect(isOff(btn('Save'))).toBe(false);
    fireEvent.change(await screen.findByLabelText('Rating (kVA)'), { target: { value: '12x' } });
    clickNode('Production'); // leaving the box drops the block (its text is gone)
    expect(isOff(btn('Save'))).toBe(false);
  });

  it('the rating text follows the value when it changes from outside (import)', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    await ready();
    clickNode('Transformer 1');
    fireEvent.change(await screen.findByLabelText('Rating (kVA)'), { target: { value: '2000' } });
    fireEvent.click(btn('Import JSON'));
    const dlg = await screen.findByRole('dialog', { name: 'Import hierarchy' });
    fireEvent.change(within(dlg).getByLabelText('Hierarchy JSON'), {
      target: {
        value: JSON.stringify({
          siteId: 'site1',
          nodes: [
            { id: 'site1', parentId: null, kind: 'site', name: 'Demo Plant' },
            { id: 'grid', parentId: 'site1', kind: 'supply', name: 'Utility Supply' },
            {
              id: 'tx1',
              parentId: 'grid',
              kind: 'transformer',
              name: 'Transformer 1',
              ratingKva: 500,
            },
          ],
        }),
      },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Import' }));
    clickNode('Transformer 1');
    expect(screen.getByLabelText('Rating (kVA)')).toHaveValue('500');
  });

  it('icon picker: roving tabindex and arrow keys select', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    await ready();
    clickNode('Production');
    const radios = () => screen.getAllByRole('radio');
    expect(radios().filter((r) => r.tabIndex === 0)).toHaveLength(1);
    expect(screen.getByRole('radio', { name: 'Default' })).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Default' }), { key: 'ArrowRight' });
    expect(screen.getByRole('radio', { name: 'Motor' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Motor' })).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('radio', { name: 'Default' })).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Motor' }), { key: 'ArrowLeft' });
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Default' }), { key: 'ArrowLeft' }); // wraps
    expect(screen.getByRole('radio', { name: 'Generic' })).toBeChecked();
  });

  it('icon select round trips through save for area, feeder and meter only', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <HierarchyPage />);
    await ready();
    clickNode('Transformer 1');
    expect(screen.queryByRole('radiogroup', { name: 'Icon' })).toBeNull();
    clickNode('Production');
    fireEvent.click(screen.getByRole('radio', { name: 'Fan' }));
    fireEvent.click(btn('Save'));
    await screen.findByText('Saved as revision 2.');
    const put = calls.find((c) => c.method === 'PUT' && c.path === '/hierarchy')!;
    expect(
      (put.body as { nodes: { name: string; icon?: string }[] }).nodes.find(
        (x) => x.name === 'Production',
      )!.icon,
    ).toBe('fan');
    clickNode('Production');
    expect(screen.getByRole('radio', { name: 'Fan' })).toBeChecked();
  });

  it('shows the server message for a 422 rating_not_allowed and a 400 schema error', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <HierarchyPage />);
    await ready();
    clickNode('Production');
    fireEvent.click(screen.getByRole('radio', { name: 'Pump' }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(
          {
            statusCode: 422,
            error: 'Unprocessable Entity',
            message: 'Invalid hierarchy',
            details: {
              issues: [
                {
                  code: 'rating_not_allowed',
                  nodeId: 'prod',
                  message: 'ratingKv is not allowed on a area',
                },
              ],
            },
          },
          422,
        ),
      ),
    );
    fireEvent.click(btn('Save'));
    expect(await screen.findByText(/server rejected the hierarchy/)).toBeInTheDocument();
    expect(screen.getByText('ratingKv is not allowed on a area')).toBeInTheDocument();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({ statusCode: 400, error: 'Bad Request', message: 'nodes.3.ratingKv: too big' }, 400),
      ),
    );
    fireEvent.click(screen.getByRole('radio', { name: 'Motor' })); // edit clears the marks
    fireEvent.click(btn('Save'));
    expect(
      await screen.findByText(/could not read the hierarchy: nodes.3.ratingKv/),
    ).toBeInTheDocument();
  });
});

describe('history', () => {
  it('views an old revision and restores it as a new one', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <HierarchyPage />);
    await ready();
    clickNode('Production');
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Prod v2' } });
    fireEvent.click(btn('Save'));
    await screen.findByText('Saved as revision 2.');

    fireEvent.click(btn('History'));
    const dlg = await screen.findByRole('dialog', { name: 'Revision history' });
    expect(await within(dlg).findByText('Revision 2')).toBeInTheDocument();
    fireEvent.click(within(dlg).getByRole('button', { name: 'View revision 1' }));
    const view = await within(dlg).findByLabelText('Revision contents');
    expect(within(view).getByText('Production')).toBeInTheDocument();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Back to list' }));

    fireEvent.click(within(dlg).getByRole('button', { name: 'Restore revision 1' }));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Confirm restore of revision 1' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Revision 3')).toBeInTheDocument();
    expect(node('Production')).toBeInTheDocument();
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts.at(-1)!.headers.get('If-Match')).toBe('2');
  });

  it('a restore replaces bad rating text and unblocks Save', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    await ready();
    clickNode('Transformer 1');
    fireEvent.change(await screen.findByLabelText('Name'), {
      target: { value: 'Transformer One' },
    });
    fireEvent.click(btn('Save'));
    await screen.findByText('Saved as revision 2.');
    fireEvent.change(await screen.findByLabelText('Rating (kVA)'), { target: { value: '12x' } });
    expect(isOff(btn('Save'))).toBe(true);
    fireEvent.click(btn('History'));
    const dlg = await screen.findByRole('dialog', { name: 'Revision history' });
    fireEvent.click(await within(dlg).findByRole('button', { name: 'Restore revision 1' }));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Confirm restore of revision 1' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByLabelText('Rating (kVA)')).toHaveValue('1600');
    expect(screen.queryByText('Enter a number')).toBeNull();
  });

  it('Discard is on while there is bad rating text, and clears it', async () => {
    wrap(backend('engineer').qc, <HierarchyPage />);
    await ready();
    clickNode('Transformer 1');
    expect(isOff(btn('Discard changes'))).toBe(true);
    fireEvent.change(await screen.findByLabelText('Rating (kVA)'), { target: { value: '12x' } });
    expect(isOff(btn('Save'))).toBe(true);
    expect(isOff(btn('Discard changes'))).toBe(false);
    fireEvent.click(btn('Discard changes'));
    expect(await screen.findByLabelText('Rating (kVA)')).toHaveValue('1600');
    expect(screen.queryByText('Enter a number')).toBeNull();
    expect(isOff(btn('Discard changes'))).toBe(true);
  });

  it('an operator can look but not restore', async () => {
    wrap(backend('operator').qc, <HierarchyPage />);
    await ready();
    fireEvent.click(btn('History'));
    const dlg = await screen.findByRole('dialog', { name: 'Revision history' });
    expect(await within(dlg).findByText(/Revision 1/)).toBeInTheDocument();
    expect(within(dlg).getByRole('button', { name: 'View revision 1' })).toBeEnabled();
  });
});

describe('a double click sends one save', () => {
  const twice = (el: HTMLElement) =>
    act(async () => {
      fireEvent.click(el);
      fireEvent.click(el);
    });

  it('"Save", then "Confirm restore"', async () => {
    const { qc, calls } = backend('engineer');
    const puts = () => calls.filter((c) => c.method === 'PUT').length;
    wrap(qc, <HierarchyPage />);
    await ready();
    clickNode('Production');
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Prod v2' } });
    await twice(btn('Save'));
    await screen.findByText('Saved as revision 2.');
    expect(puts()).toBe(1);

    fireEvent.click(btn('History'));
    const dlg = await screen.findByRole('dialog', { name: 'Revision history' });
    fireEvent.click(await within(dlg).findByRole('button', { name: 'Restore revision 1' }));
    await twice(within(dlg).getByRole('button', { name: 'Confirm restore of revision 1' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(puts()).toBe(2);
  });
});

describe('a save refused with a sentence', () => {
  const SENTENCE =
    '"PM-31" took over from another meter: its place "Incomer" must stay in the tree with it. Undo the replacement first.';
  const refusing = (status: number, details?: unknown) =>
    backend('engineer', (method, path) =>
      method === 'PUT' && path === '/hierarchy'
        ? json({ statusCode: status, error: 'Refused', message: SENTENCE, details }, status)
        : undefined,
    );
  const editAndSave = async () => {
    await ready();
    clickNode('Production');
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Prod v2' } });
    fireEvent.click(btn('Save'));
  };

  it.each([
    [422, 'no details', undefined],
    [422, 'an empty list of issues', { issues: [] }],
    [403, 'no details', undefined],
  ])('shows it for a %s with %s', async (status, _, details) => {
    const { qc } = refusing(status, details);
    wrap(qc, <HierarchyPage />);
    await editAndSave();
    expect(await screen.findByRole('alert')).toHaveTextContent(SENTENCE);
    expect(screen.queryByText(/Problems are marked/)).toBeNull();
    // the edit is kept, and it can be tried again
    expect(node('Prod v2')).toBeInTheDocument();
    expect(isOff(btn('Save'))).toBe(false);
  });

  it.each([
    ['no message', { statusCode: 422 }],
    ['an empty message', { statusCode: 422, message: '' }],
    ['no body at all', undefined],
  ])('says that no reason was given for a 422 with %s', async (_, body) => {
    const { qc } = backend('engineer', (method, path) =>
      method === 'PUT' && path === '/hierarchy'
        ? body
          ? json(body, 422)
          : new Response(null, { status: 422 })
        : undefined,
    );
    wrap(qc, <HierarchyPage />);
    await editAndSave();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The server refused the change and gave no reason.',
    );
  });

  it('shows the sentence when `issues` is not a list', async () => {
    const { qc } = refusing(422, { issues: 'none' });
    wrap(qc, <HierarchyPage />);
    await editAndSave();
    expect(await screen.findByRole('alert')).toHaveTextContent(SENTENCE);
    expect(screen.queryByText(/Problems are marked/)).toBeNull();
  });

  it('shows it when a restore of an old revision is refused', async () => {
    let refuse = false;
    const { qc } = backend('engineer', (method, path) =>
      refuse && method === 'PUT' && path === '/hierarchy'
        ? json({ statusCode: 422, error: 'Refused', message: SENTENCE }, 422)
        : undefined,
    );
    wrap(qc, <HierarchyPage />);
    await editAndSave();
    await screen.findByText('Saved as revision 2.');
    refuse = true;
    fireEvent.click(btn('History'));
    const dlg = await screen.findByRole('dialog', { name: 'Revision history' });
    fireEvent.click(await within(dlg).findByRole('button', { name: 'Restore revision 1' }));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Confirm restore of revision 1' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent(SENTENCE);
    expect(screen.queryByText(/^Restored\./)).toBeNull();
  });
});

describe('breaker names and transformer windings', () => {
  const FIELD = 'Breaker name';
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  type Calls = ReturnType<typeof backend>['calls'];
  const sent = (calls: Calls) => {
    const put = calls.filter((c) => c.method === 'PUT' && c.path === '/hierarchy').at(-1)!;
    return (put.body as { nodes: Record<string, unknown>[] }).nodes;
  };
  const byName = (nodes: Record<string, unknown>[], name: string) =>
    nodes.find((x) => x.name === name)!;
  const noEmptyKeys = (nodes: Record<string, unknown>[]) => {
    for (const x of nodes)
      for (const key of ['breakerName', 'primaryWinding', 'secondaryWinding'])
        if (key in x) expect(x[key], `${String(x.name)} ${key}`).toBeTruthy();
  };
  const save = async (revision: number) => {
    fireEvent.click(btn('Save'));
    await screen.findByText(`Saved as revision ${revision}.`);
  };
  const open = async (
    role: 'engineer' | 'viewer' = 'engineer',
    over?: Parameters<typeof backend>[1],
  ) => {
    const b = backend(role, over);
    wrap(b.qc, <HierarchyPage />);
    await ready();
    return b;
  };
  /** The demo tree with every field entered somewhere, a place that draws no breaker included. */
  const entered = (method: string, path: string) =>
    method === 'GET' && path === '/hierarchy'
      ? json({
          ...mockHierarchy(),
          nodes: mockHierarchy().nodes.map((x) =>
            x.id === 'tx1'
              ? { ...x, breakerName: 'Q1', primaryWinding: 'delta', secondaryWinding: 'star' }
              : x.id === 'grid'
                ? { ...x, breakerName: 'QS' }
                : x,
          ),
        })
      : undefined;

  it('a transformer takes a name and both windings, sent with the save and shown after it', async () => {
    const { calls } = await open();
    clickNode('Transformer 1');
    expect(screen.getByLabelText(FIELD)).toHaveValue('');
    expect(screen.getByLabelText(FIELD)).toHaveAccessibleDescription(
      /Example: Q1\. Name of the breaker on the one-line diagram\..*the incomer/,
    );
    expect(screen.getByLabelText('Primary winding')).toHaveValue('');
    expect(screen.getByLabelText('Secondary winding')).toHaveValue('');
    expect(
      within(screen.getByLabelText('Primary winding'))
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Not entered', 'Delta', 'Star']);
    expect(screen.getByText('As on the nameplate.')).toBeInTheDocument();
    // a space typed in the middle stays in the box
    type(FIELD, 'Q ');
    expect(screen.getByLabelText(FIELD)).toHaveValue('Q ');
    type(FIELD, 'Q 1');
    type('Primary winding', 'delta');
    type('Secondary winding', 'star');
    expect(within(block('Transformer 1')).getByText('Q 1')).toHaveClass('q-hed-sub');
    await save(2);
    const nodes = sent(calls);
    expect(byName(nodes, 'Transformer 1')).toMatchObject({
      breakerName: 'Q 1',
      primaryWinding: 'delta',
      secondaryWinding: 'star',
    });
    for (const key of ['breakerName', 'primaryWinding', 'secondaryWinding'])
      expect(key in byName(nodes, 'Production')).toBe(false);
    expect(screen.getByLabelText(FIELD)).toHaveValue('Q 1');
    expect(screen.getByLabelText('Primary winding')).toHaveValue('delta');
    expect(screen.queryByText('Unsaved changes')).toBeNull();

    type(FIELD, '');
    type('Primary winding', '');
    type('Secondary winding', '');
    await save(3);
    const cleared = byName(sent(calls), 'Transformer 1');
    for (const key of ['breakerName', 'primaryWinding', 'secondaryWinding'])
      expect(key in cleared).toBe(false);
    noEmptyKeys(sent(calls));
  });

  it('typing and then emptying a box leaves the tree unchanged; blanks are not sent', async () => {
    const { calls } = await open();
    clickNode('Production');
    expect(screen.queryByLabelText('Primary winding')).toBeNull();
    type(FIELD, 'Q2');
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    type(FIELD, '   ');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    type('Name', 'Production hall');
    await save(2);
    expect('breakerName' in byName(sent(calls), 'Production hall')).toBe(false);
    noEmptyKeys(sent(calls));
  });

  it('a total meter has no box: the name is entered on its parent', async () => {
    await open();
    clickNode('Main Incomer');
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(screen.getByText('Breaker name: entered on Transformer 1.')).toBeInTheDocument();
  });

  it('a stored name stays editable where no breaker is drawn, and says why', async () => {
    await open();
    clickNode('HVAC Plant');
    type(FIELD, 'Q4');
    fireEvent.click(screen.getByLabelText(/Measures the total of/));
    expect(screen.getByLabelText(FIELD)).toHaveValue('Q4');
    expect(screen.getByLabelText(FIELD)).toHaveAccessibleDescription(
      /Not used on the diagram: a meter marked Total has no breaker of its own/,
    );
    expect(screen.queryByText(/Breaker name: entered on/)).toBeNull();
    expect(isOff(btn('Save'))).toBe(false); // never makes the tree unsaveable
  });

  it('a supply with a transformer and the site above it have no box', async () => {
    await open();
    clickNode('Utility Supply');
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    clickNode('Demo Plant');
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    fireEvent.click(btn('Add supply'));
    expect(screen.getByLabelText(FIELD)).toBeInTheDocument(); // no transformer yet
  });

  it('a total meter at the root beside a supply without transformer names the supply, which has the box', async () => {
    await open();
    await openImport(
      JSON.stringify({
        siteId: 'site1',
        nodes: [
          { id: 'site1', parentId: null, kind: 'site', name: 'Demo Plant' },
          { id: 'grid', parentId: 'site1', kind: 'supply', name: 'Utility Supply' },
          {
            id: 'main',
            parentId: 'site1',
            kind: 'meter',
            name: 'Main Incomer',
            deviceId: 'mtr-10',
            isTotal: true,
          },
        ],
      }),
    );
    clickNode('Main Incomer');
    expect(screen.queryByLabelText(FIELD)).toBeNull();
    expect(screen.getByText('Breaker name: entered on Utility Supply.')).toBeInTheDocument();
    clickNode('Utility Supply');
    expect(screen.getByLabelText(FIELD)).toBeInTheDocument();
    clickNode('Demo Plant');
    expect(screen.queryByLabelText(FIELD)).toBeNull();
  });

  it('blocks Save for a name over 16 characters', async () => {
    await open();
    clickNode('Production');
    type(FIELD, 'x'.repeat(17));
    expect(
      screen.getAllByText('Breaker name must be at most 16 characters').length,
    ).toBeGreaterThan(1); // under the box and on the tree
    expect(isOff(btn('Save'))).toBe(true);
    type(FIELD, ` ${'x'.repeat(16)} `);
    expect(isOff(btn('Save'))).toBe(false);
  });

  it('a viewer sees the values and cannot change them', async () => {
    await open('viewer', entered);
    expect(within(block('Transformer 1')).getByText('Q1')).toBeInTheDocument();
    clickNode('Transformer 1');
    expect(screen.getByLabelText(FIELD)).toHaveValue('Q1');
    expect(screen.getByLabelText(FIELD)).toHaveAttribute('readonly');
    for (const [label, value] of [
      ['Primary winding', 'delta'],
      ['Secondary winding', 'star'],
    ] as const) {
      expect(screen.getByLabelText(label)).toHaveValue(value);
      expect(screen.getByLabelText(label)).toBeDisabled();
    }
    clickNode('Utility Supply');
    expect(screen.getByLabelText(FIELD)).toHaveValue('QS');
    expect(screen.getByLabelText(FIELD)).toHaveAccessibleDescription(/named on Transformer 1\./);
  });

  it('export and import carry the fields', async () => {
    const urls: Blob[] = [];
    URL.createObjectURL = (b: Blob | MediaSource) => {
      urls.push(b as Blob);
      return 'blob:x';
    };
    URL.revokeObjectURL = () => undefined;
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    await open('engineer', entered);
    fireEvent.click(btn('Export JSON'));
    const text = await new Promise<string>((res) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result));
      r.readAsText(urls[0]!);
    });
    click.mockRestore();
    const doc = JSON.parse(text) as { nodes: Record<string, unknown>[] };
    expect(byName(doc.nodes, 'Transformer 1')).toMatchObject({
      breakerName: 'Q1',
      primaryWinding: 'delta',
      secondaryWinding: 'star',
    });
    byName(doc.nodes, 'Transformer 1').breakerName = 'Q9';
    await openImport(JSON.stringify(doc));
    clickNode('Transformer 1');
    expect(screen.getByLabelText(FIELD)).toHaveValue('Q9');
    expect(screen.getByLabelText('Primary winding')).toHaveValue('delta');
    expect(screen.getByLabelText('Secondary winding')).toHaveValue('star');
  });

  it('counts each field as a difference in a conflict review', async () => {
    await open();
    clickNode('Transformer 1');
    type('Secondary winding', 'star');
    clickNode('Production');
    type(FIELD, 'Q2');
    bumpMockHierarchyRevision();
    fireEvent.click(btn('Save'));
    const alert = await screen.findByTestId('conflict');
    fireEvent.click(within(alert).getByRole('button', { name: 'Review differences' }));
    await waitFor(() =>
      expect(alert).toHaveTextContent('Changed differently: Transformer 1, Production'),
    );
  });

  it('restoring a revision brings them back', async () => {
    const { calls } = await open();
    clickNode('Transformer 1');
    type(FIELD, 'Q1');
    type('Primary winding', 'delta');
    await save(2);
    type(FIELD, '');
    type('Primary winding', '');
    await save(3);
    fireEvent.click(btn('History'));
    const dlg = await screen.findByRole('dialog', { name: 'Revision history' });
    fireEvent.click(await within(dlg).findByRole('button', { name: 'Restore revision 2' }));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Confirm restore of revision 2' }));
    await screen.findByText('Restored. Saved as revision 4.');
    expect(byName(sent(calls), 'Transformer 1')).toMatchObject({
      breakerName: 'Q1',
      primaryWinding: 'delta',
    });
    expect(screen.getByLabelText(FIELD)).toHaveValue('Q1');
    expect(screen.getByLabelText('Primary winding')).toHaveValue('delta');
  });
});
