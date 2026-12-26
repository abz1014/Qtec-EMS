import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlarmRule, AlarmRuleV2Dto } from '@qtech-ems/contracts';
import { mockRules, setMockRules } from '@/shared/api/mock/alarms';
import { mockRuleDocs } from '@/shared/api/mock/alarmRuleDocs';
import { json } from '@/shared/api/mock/handlers/types';
import { backend, wrap } from '../testBackend';
import { AlarmRulesPage } from './AlarmRulesPage';
import { withoutNote } from './DemandRules';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

/** The W5 demand rule of a database the demand migration has not run on yet (B2.6w retired it for new ones). */
const W5_DEMAND: AlarmRule = {
  id: 'mock-rule-demand_mdi',
  siteId: 'site1',
  kind: 'demand_mdi',
  scopeNodeId: null,
  enabled: true,
  priority: 'medium',
  params: { pct: null },
  raiseDelayS: 5,
  clearDelayS: 30,
  updatedAt: '2026-12-01T09:00:00.000Z',
};
const withW5Demand = (over: Partial<AlarmRule> = {}) =>
  setMockRules([...mockRules(), { ...W5_DEMAND, ...over }]);

const card = () =>
  screen.findByRole('region', { name: 'Demand rule Site demand (MDI), Whole site' });
/** Replaces the mock hierarchy (the revision is 1 after `backend`). */
async function putTree(nodes: Record<string, unknown>[]) {
  const res = await fetch('/api/v1/hierarchy', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'If-Match': '1' },
    body: JSON.stringify({
      siteId: 'site1',
      nodes: nodes.map((n) => ({ deviceId: null, isTotal: false, ...n })),
    }),
  });
  expect(res.status).toBe(200);
}
const optionNames = (sel: HTMLElement) =>
  within(sel)
    .getAllByRole('option')
    .map((o) => o.textContent);

describe('demand source on the alarm rules page', () => {
  it('defaults to summing all incomers and shows no meter picker', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await card();
    expect(within(c).getByRole('radio', { name: 'Sum all incomers' })).toBeChecked();
    expect(within(c).getByRole('radio', { name: 'Specific meter' })).not.toBeChecked();
    expect(within(c).queryByRole('combobox', { name: 'Meter or device' })).toBeNull();
  });

  it('lists only live meters by name and patches the pinned meter', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await card();
    fireEvent.click(within(c).getByRole('radio', { name: 'Specific meter' }));
    const picker = within(c).getByRole('combobox', { name: 'Meter or device' });
    expect(optionNames(picker)).toEqual([
      'Choose a meter',
      'Main Incomer',
      'Compressor Room',
      'HVAC Plant',
      'Workshop',
    ]);
    // a whole-site rule also offers the live meters nobody placed in the tree, under their own heading
    const group = within(picker).getByRole('group', { name: 'Unassigned' });
    expect(
      within(group)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Workshop']);
    const save = within(c).getByRole('button', { name: /Save demand rule/ });
    expect(off(save)).toBe(true);
    fireEvent.change(picker, { target: { value: 'mtr-11' } });
    fireEvent.click(within(c).getByRole('button', { name: /Save demand rule/ }));
    await waitFor(() => expect(calls.some((x) => x.method === 'PATCH')).toBe(true));
    const patch = calls.find((x) => x.method === 'PATCH')!;
    expect(patch.path).toBe('/alarms/rules/mock-demand-site');
    expect(patch.body).toEqual({ source: { mode: 'meter', deviceId: 'mtr-11' } });
    expect(patch.headers.get('If-Match')).toBe('1');
    await waitFor(() =>
      expect(mockRuleDocs()[0]!.doc['source']).toEqual({ mode: 'meter', deviceId: 'mtr-11' }),
    );
    // read back from doc.source: the saved card remounts with the meter chosen
    await waitFor(async () => {
      const fresh = await card();
      expect(within(fresh).getByRole('radio', { name: 'Specific meter' })).toBeChecked();
      expect(within(fresh).getByRole('combobox', { name: 'Meter or device' })).toHaveValue(
        'mtr-11',
      );
    });
  });

  it('sends the whole document with the source when the name changes', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await card();
    fireEvent.change(within(c).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Plant demand' },
    });
    fireEvent.click(within(c).getByRole('button', { name: /Save demand rule/ }));
    await waitFor(() => expect(calls.some((x) => x.method === 'PUT')).toBe(true));
    const put = calls.find((x) => x.method === 'PUT' && x.path.includes('mock-demand-site'))!;
    expect(put.body).toMatchObject({
      type: 'demand_mdi',
      name: 'Plant demand',
      source: { mode: 'sum' },
      scope: { kind: 'all' },
    });
  });

  it('adds a rule on a node: picker offers only meters under that node, payload carries the source', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const add = await screen.findByRole('region', { name: 'Add a demand rule' });
    fireEvent.change(within(add).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Production demand' },
    });
    fireEvent.change(within(add).getByRole('combobox', { name: 'Applies to' }), {
      target: { value: 'prod' },
    });
    fireEvent.click(within(add).getByRole('radio', { name: 'Specific meter' }));
    const picker = within(add).getByRole('combobox', { name: 'Meter or device' });
    expect(optionNames(picker)).toEqual(['Choose a meter', 'Compressor Room']);
    // under Utilities the retired meter is left out as well
    fireEvent.change(within(add).getByRole('combobox', { name: 'Applies to' }), {
      target: { value: 'util' },
    });
    expect(optionNames(within(add).getByRole('combobox', { name: 'Meter or device' }))).toEqual([
      'Choose a meter',
      'HVAC Plant',
    ]);
    fireEvent.change(within(add).getByRole('combobox', { name: 'Meter or device' }), {
      target: { value: 'mtr-12' },
    });
    fireEvent.click(within(add).getByRole('button', { name: 'Add demand rule' }));
    await waitFor(() => expect(calls.some((x) => x.method === 'POST')).toBe(true));
    const post = calls.find((x) => x.method === 'POST')!;
    expect(post.body).toMatchObject({
      type: 'demand_mdi',
      name: 'Production demand',
      scope: { kind: 'node', id: 'util', includeDescendants: true },
      source: { mode: 'meter', deviceId: 'mtr-12' },
    });
    expect(
      await screen.findByRole('region', { name: /Demand rule Production demand/ }),
    ).toBeTruthy();
  });

  it('adds a site rule that sums by default', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const add = await screen.findByRole('region', { name: 'Add a demand rule' });
    const btn = within(add).getByRole('button', { name: 'Add demand rule' });
    expect(off(btn)).toBe(true);
    fireEvent.change(within(add).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Second' },
    });
    fireEvent.click(within(add).getByRole('button', { name: 'Add demand rule' }));
    await waitFor(() => expect(calls.some((x) => x.method === 'POST')).toBe(true));
    expect(calls.find((x) => x.method === 'POST')!.body).toMatchObject({
      scope: { kind: 'all' },
      source: { mode: 'sum' },
    });
  });

  it("shows the API's 400 message on the Demand source field", async () => {
    const { qc } = backend('engineer', (method) =>
      method === 'PATCH'
        ? json(
            {
              statusCode: 400,
              error: 'Bad Request',
              message: 'pinned meter "mtr-11" is not under the rule node',
            },
            400,
          )
        : undefined,
    );
    wrap(qc, <AlarmRulesPage />);
    const c = await card();
    fireEvent.click(within(c).getByRole('radio', { name: 'Specific meter' }));
    fireEvent.change(within(c).getByRole('combobox', { name: 'Meter or device' }), {
      target: { value: 'mtr-11' },
    });
    fireEvent.click(within(c).getByRole('button', { name: /Save demand rule/ }));
    const group = within(c).getByRole('group', { name: 'Demand source' });
    expect(await within(group).findByRole('alert')).toHaveTextContent(
      'pinned meter "mtr-11" is not under the rule node',
    );
  });

  it('shows unresolvedReason on a demand rule whose pinned meter is retired', async () => {
    const reason = 'Pinned meter "Old Chiller" is retired';
    const { qc } = backend('engineer');
    // a stored rule pinned to a meter that was retired later: the mock reports why it cannot be read
    mockRuleDocs().push({
      ...(mockRuleDocs()[0] as AlarmRuleV2Dto),
      id: 'mock-pinned',
      name: 'Utilities demand',
      scopeNodeId: 'util',
      doc: {
        type: 'demand_mdi',
        name: 'Utilities demand',
        enabled: true,
        priority: 'high',
        scope: { kind: 'node', id: 'util', includeDescendants: true },
        source: { mode: 'meter', deviceId: 'mtr-9' },
      },
    });
    wrap(qc, <AlarmRulesPage />);
    const c = await screen.findByRole('region', {
      name: 'Demand rule Utilities demand, Utilities',
    });
    expect(within(c).getByText(reason, { exact: false })).toBeInTheDocument();
    expect(within(c).getByText('Not being checked.')).toBeInTheDocument();
    // the retired pin stays visible but cannot be chosen
    const picker = within(c).getByRole('combobox', { name: 'Meter or device' });
    expect(
      within(picker).getByRole('option', { name: 'Old Chiller (not available)' }),
    ).toBeDisabled();
    // the rule without a problem has no warning
    expect(within(await card()).queryByText('Not being checked.')).toBeNull();
  });

  it('shows unresolvedReason on the W5 site demand row when no incomer measures the site', async () => {
    const reason = 'no incomer (Total meter) measures the rule node';
    const { qc } = backend('engineer');
    withW5Demand();
    await putTree([{ id: 'site1', parentId: null, kind: 'site', name: 'Demo Plant' }]);
    wrap(qc, <AlarmRulesPage />);
    const row = await screen.findByRole('region', {
      name: 'Demand vs contract MDI rule, Whole site',
    });
    expect(within(row).getByText(reason, { exact: false })).toBeInTheDocument();
    expect(within(await card()).getByText(reason, { exact: false })).toBeInTheDocument();
  });

  it('tells two meters with the same name apart by their parent path', async () => {
    const { qc } = backend('engineer');
    const meter = (id: string, parentId: string, deviceId: string) => ({
      id,
      parentId,
      kind: 'meter',
      name: 'Meter',
      deviceId,
      isTotal: false,
    });
    await putTree([
      { id: 'site1', parentId: null, kind: 'site', name: 'Demo Plant' },
      { id: 'l1', parentId: 'site1', kind: 'area', name: 'Line 1' },
      { id: 'l2', parentId: 'site1', kind: 'area', name: 'Line 2' },
      meter('m1', 'l1', 'mtr-10'),
      meter('m2', 'l2', 'mtr-11'),
    ]);
    wrap(qc, <AlarmRulesPage />);
    const c = await card();
    fireEvent.click(within(c).getByRole('radio', { name: 'Specific meter' }));
    const picker = within(c).getByRole('combobox', { name: 'Meter or device' });
    const names = optionNames(picker);
    expect(names).toContain('Meter (Line 1)');
    expect(names).toContain('Meter (Line 2)');
    expect(names).not.toContain('Meter');
    // a name that is unique stays as it is
    expect(names).toContain('Workshop');
  });

  it('keeps "Saved." after the refetch returns revision 2 and the card remounts', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const before = await card();
    fireEvent.change(within(before).getByRole('combobox', { name: 'Priority' }), {
      target: { value: 'medium' },
    });
    fireEvent.click(within(before).getByRole('button', { name: /Save demand rule/ }));
    await waitFor(() => expect(mockRuleDocs()[0]!.revision).toBe(2));
    await waitFor(() => expect(before.isConnected).toBe(false));
    const after = await card();
    expect(within(after).getByRole('combobox', { name: 'Priority' })).toHaveValue('medium');
    expect(within(after).getByText('Saved.')).toBeInTheDocument();
  });

  it('clears a pinned meter that is not under the new scope in the add form', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const add = await screen.findByRole('region', { name: 'Add a demand rule' });
    fireEvent.click(within(add).getByRole('radio', { name: 'Specific meter' }));
    fireEvent.change(within(add).getByRole('combobox', { name: 'Meter or device' }), {
      target: { value: 'mtr-11' },
    });
    fireEvent.change(within(add).getByRole('combobox', { name: 'Applies to' }), {
      target: { value: 'util' },
    });
    expect(within(add).getByRole('combobox', { name: 'Meter or device' })).toHaveValue('');
    // a pin that is still under the new scope is kept
    fireEvent.change(within(add).getByRole('combobox', { name: 'Meter or device' }), {
      target: { value: 'mtr-12' },
    });
    fireEvent.change(within(add).getByRole('combobox', { name: 'Applies to' }), {
      target: { value: '' },
    });
    expect(within(add).getByRole('combobox', { name: 'Meter or device' })).toHaveValue('mtr-12');
  });

  it('puts a 400 that is not about the pinned meter in the card message, not on the field', async () => {
    const { qc } = backend('engineer', (method) =>
      method === 'PATCH'
        ? json({ statusCode: 400, error: 'Bad Request', message: 'priority is invalid' }, 400)
        : undefined,
    );
    wrap(qc, <AlarmRulesPage />);
    const c = await card();
    fireEvent.click(within(c).getByRole('radio', { name: 'Specific meter' }));
    fireEvent.change(within(c).getByRole('combobox', { name: 'Meter or device' }), {
      target: { value: 'mtr-11' },
    });
    fireEvent.click(within(c).getByRole('button', { name: /Save demand rule/ }));
    const alert = await within(c).findByRole('alert');
    expect(alert).toHaveTextContent('priority is invalid');
    const group = within(c).getByRole('group', { name: 'Demand source' });
    expect(within(group).queryByRole('alert')).toBeNull();
    expect(within(c).getByRole('combobox', { name: 'Meter or device' })).not.toHaveAttribute(
      'aria-invalid',
    );
  });

  it('marks the meter select invalid and described by the pin error', async () => {
    const { qc } = backend('engineer', (method) =>
      method === 'PATCH'
        ? json(
            { statusCode: 400, error: 'Bad Request', message: 'pinned meter "mtr-11" is retired' },
            400,
          )
        : undefined,
    );
    wrap(qc, <AlarmRulesPage />);
    const c = await card();
    fireEvent.click(within(c).getByRole('radio', { name: 'Specific meter' }));
    fireEvent.change(within(c).getByRole('combobox', { name: 'Meter or device' }), {
      target: { value: 'mtr-11' },
    });
    fireEvent.click(within(c).getByRole('button', { name: /Save demand rule/ }));
    const err = await within(c).findByText('pinned meter "mtr-11" is retired');
    const select = within(c).getByRole('combobox', { name: 'Meter or device' });
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(select.getAttribute('aria-describedby')).toContain(err.id);
  });

  it('after a 409 keeps the message and reloads the rule', async () => {
    let first = true;
    const { qc, calls } = backend('engineer', (method) => {
      if (method !== 'PATCH' || !first) return undefined;
      first = false;
      return json(
        {
          statusCode: 409,
          error: 'Conflict',
          message: 'The rule changed',
          details: { currentRevision: 5 },
        },
        409,
      );
    });
    wrap(qc, <AlarmRulesPage />);
    const c = await card();
    fireEvent.change(within(c).getByRole('combobox', { name: 'Priority' }), {
      target: { value: 'low' },
    });
    const listsBefore = calls.filter((x) => x.path === '/alarms/rules').length;
    fireEvent.click(within(c).getByRole('button', { name: /Save demand rule/ }));
    expect(await screen.findByText('The rule changed')).toBeInTheDocument();
    await waitFor(() =>
      expect(calls.filter((x) => x.path === '/alarms/rules').length).toBeGreaterThan(listsBefore),
    );
    expect(screen.getByText('The rule changed')).toBeInTheDocument();
  });

  it('says so when the newer version was saved under the same name', async () => {
    const { qc } = backend('engineer', (method) =>
      method !== 'PATCH'
        ? undefined
        : json(
            {
              statusCode: 409,
              error: 'Conflict',
              message: 'rule was changed by someone else (current revision 9); reload and retry',
              details: { currentRevision: 9, savedByYou: true },
            },
            409,
          ),
    );
    wrap(qc, <AlarmRulesPage />);
    const c = await card();
    fireEvent.change(within(c).getByRole('combobox', { name: 'Priority' }), {
      target: { value: 'low' },
    });
    fireEvent.click(within(c).getByRole('button', { name: /Save demand rule/ }));
    expect(
      await screen.findByText(
        'A newer version was saved under your name. Your change may already be stored. Review the differences.',
      ),
    ).toBeInTheDocument();
  });

  it('hints at duplicate alarms while the W5 site demand rule is on', async () => {
    const { qc } = backend('engineer');
    withW5Demand();
    wrap(qc, <AlarmRulesPage />);
    expect(await screen.findByText(/turn it off to avoid duplicate alarms/)).toBeInTheDocument();
  });

  it('says what empty and filled demand boxes do, and that the alarm level is High', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await card();
    await waitFor(() =>
      expect(c).toHaveTextContent(
        'Both empty: warns at 85 %, alarms at 90 % (Limits and targets). Only "Warn at" filled: no alarm level. Only "Alarm at" filled: also warns at 90 %.',
      ),
    );
    expect(c).not.toHaveTextContent('Empty: automatic');
    const priority = within(c).getByLabelText('Priority');
    expect(priority).toHaveAccessibleDescription('The alarm level is always High.');
    fireEvent.change(within(c).getByLabelText(/^Warn at/), { target: { value: '80' } });
    expect(priority).toHaveAccessibleDescription('The alarm level is always High.');
    fireEvent.change(within(c).getByLabelText(/^Alarm at/), { target: { value: '' } });
    expect(c).not.toHaveTextContent('The alarm level is always High.');
  });

  it('tells the user a level clears 2 points below its setting', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    await card();
    expect(
      (await screen.findAllByText(/clears only once demand is 2 points/)).length,
    ).toBeGreaterThan(0);
  });

  it('shows the clear margin on the site-wide demand card too', async () => {
    const { qc } = backend('engineer');
    withW5Demand();
    wrap(qc, <AlarmRulesPage />);
    await card();
    const field = await screen.findByLabelText(/Alert when demand reaches/);
    const ids = (field.getAttribute('aria-describedby') ?? '').split(' ');
    const text = ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
    expect(text).toMatch(/clears only once demand is 2 points of the contract MDI/);
  });

  it('hides the duplicate-alarm hint when the W5 site demand rule is off', async () => {
    const { qc } = backend('engineer');
    withW5Demand({ enabled: false });
    wrap(qc, <AlarmRulesPage />);
    await card();
    expect(screen.queryByText(/turn it off to avoid duplicate alarms/)).toBeNull();
  });

  it('after the migration (no legacy demand rule) shows no W5 demand card, no hint and no note (B2.6w)', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    await card();
    expect(
      screen.queryByRole('region', { name: 'Demand vs contract MDI rule, Whole site' }),
    ).toBeNull();
    expect(screen.queryByText(/turn it off to avoid duplicate alarms/)).toBeNull();
    expect(screen.queryByTestId('demand-migration-note')).toBeNull();
    // the W5 demand rule can no longer be added: the API refuses it with a 400
    const add = screen.getByRole('combobox', { name: 'Rule' });
    expect(optionNames(add)).not.toContain('Demand vs contract MDI');
  });

  it('on an unconverted database the W5 demand card stays, with a note to run the migration (B2.6w)', async () => {
    const { qc } = backend('engineer');
    withW5Demand();
    wrap(qc, <AlarmRulesPage />);
    await card();
    expect(
      await screen.findByRole('region', { name: 'Demand vs contract MDI rule, Whole site' }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('demand-migration-note')).toHaveTextContent(
      'Run the demand rule migration',
    );
  });

  it('asks before deleting a demand rule and sends If-Match', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await card();
    fireEvent.click(within(c).getByRole('button', { name: /Delete demand rule/ }));
    const dlg = await screen.findByRole('dialog', { name: 'Delete this rule?' });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.some((x) => x.method === 'DELETE')).toBe(false);
    fireEvent.click(within(c).getByRole('button', { name: /Delete demand rule/ }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() => expect(calls.some((x) => x.method === 'DELETE')).toBe(true));
    const del = calls.find((x) => x.method === 'DELETE')!;
    expect(del.path).toBe('/alarms/rules/mock-demand-site');
    expect(del.headers.get('If-Match')).toBe('1');
    await waitFor(() => expect(mockRuleDocs()).toHaveLength(0));
  });

  it('asks before deleting a W5 rule and sends If-Match', async () => {
    const { qc, calls } = backend('engineer');
    setMockRules([
      ...mockRules(),
      {
        id: 'w5-util',
        siteId: 'site1',
        kind: 'voltage_ln',
        scopeNodeId: 'util',
        enabled: true,
        priority: 'high',
        params: { nominalV: null, tolPct: null },
        raiseDelayS: 5,
        clearDelayS: 10,
        updatedAt: '2026-12-01T09:00:00.000Z',
      },
    ]);
    wrap(qc, <AlarmRulesPage />);
    const del = (await screen.findAllByRole('button', { name: /^Delete .* rule, / }))[0]!;
    fireEvent.click(del);
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() => expect(calls.some((x) => x.method === 'DELETE')).toBe(true));
    expect(calls.find((x) => x.method === 'DELETE')!.headers.get('If-Match')).toBe('1');
  });

  it('shows the 409 text of a delete on a rule someone else changed', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await card();
    mockRuleDocs()[0]!.revision = 4; // changed behind the page's back
    fireEvent.click(within(c).getByRole('button', { name: /Delete demand rule/ }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
    );
    expect(await screen.findByText(/current revision 4\); reload and retry/)).toBeInTheDocument();
    expect(mockRuleDocs()).toHaveLength(1);
  });

  it('clears the Saved note and an error note on the first edit', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const before = await card();
    fireEvent.change(within(before).getByRole('combobox', { name: 'Priority' }), {
      target: { value: 'medium' },
    });
    fireEvent.click(within(before).getByRole('button', { name: /Save demand rule/ }));
    await waitFor(() => expect(before.isConnected).toBe(false));
    const after = await card();
    expect(within(after).getByText('Saved.')).toBeInTheDocument();
    fireEvent.change(within(after).getByRole('combobox', { name: 'Priority' }), {
      target: { value: 'low' },
    });
    expect(within(after).queryByText('Saved.')).toBeNull();
  });

  it('drops the note of a deleted rule', () => {
    const note = { ok: true, text: 'Saved.' };
    expect(withoutNote({ a: note, b: note }, 'a')).toEqual({ b: note });
  });

  it('shows an error line when the demand rules cannot be loaded', async () => {
    const { qc } = backend('engineer');
    const orig = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('include=all')
        ? json({ statusCode: 500, error: 'Internal', message: 'boom' }, 500)
        : orig(input, init),
    );
    wrap(qc, <AlarmRulesPage />);
    expect(await screen.findByText('Could not load the demand rules.')).toBeInTheDocument();
  });

  it.each(['viewer', 'operator'] as const)(
    '%s reads demand rules but cannot edit them',
    async (role) => {
      const { qc, calls } = backend(role);
      wrap(qc, <AlarmRulesPage />);
      const c = await card();
      expect(within(c).getByRole('radio', { name: 'Specific meter' })).toBeDisabled();
      expect(off(within(c).getByRole('button', { name: /Save demand rule/ }))).toBe(true);
      expect(within(c).getByRole('button', { name: /Delete demand rule/ })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
      expect(calls.some((x) => ['PATCH', 'PUT', 'POST'].includes(x.method))).toBe(false);
    },
  );
});

describe('adding a demand rule', () => {
  it('sends one rule for a double click', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const add = await screen.findByRole('region', { name: 'Add a demand rule' });
    fireEvent.change(within(add).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Second' },
    });
    const yes = within(add).getByRole('button', { name: 'Add demand rule' });
    await waitFor(() => expect(yes.getAttribute('aria-disabled')).not.toBe('true'));
    await act(async () => {
      fireEvent.click(yes);
      fireEvent.click(yes);
    });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });
});

describe('saving a demand rule', () => {
  it('sends one save for a double Enter', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await card();
    fireEvent.click(within(c).getByRole('radio', { name: 'Specific meter' }));
    fireEvent.change(within(c).getByRole('combobox', { name: 'Meter or device' }), {
      target: { value: 'mtr-12' },
    });
    const form = c.querySelector('form')!;
    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    expect(calls.filter((x) => x.method === 'PUT' || x.method === 'PATCH')).toHaveLength(1);
  });
});
