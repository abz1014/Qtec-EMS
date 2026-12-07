import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlarmRuleV2Dto } from '@qtech-ems/contracts';
import { mockRules } from '@/shared/api/mock/alarms';
import { mockRuleDocs } from '@/shared/api/mock/alarmRuleDocs';
import { json } from '@/shared/api/mock/handlers/types';
import { backend, wrap } from '../testBackend';
import { AlarmRulesPage } from './AlarmRulesPage';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

const card = () =>
  screen.findByRole('region', { name: 'Demand rule Site demand (MDI), Whole site' });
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
    expect(within(c).queryByRole('combobox', { name: 'Meter' })).toBeNull();
  });

  it('lists only live meters by name and patches the pinned meter', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await card();
    fireEvent.click(within(c).getByRole('radio', { name: 'Specific meter' }));
    const picker = within(c).getByRole('combobox', { name: 'Meter' });
    expect(optionNames(picker)).toEqual([
      'Choose a meter',
      'Main Incomer',
      'Compressor Room',
      'HVAC Plant',
    ]);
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
      expect(within(fresh).getByRole('combobox', { name: 'Meter' })).toHaveValue('mtr-11');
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
    const picker = within(add).getByRole('combobox', { name: 'Meter' });
    expect(optionNames(picker)).toEqual(['Choose a meter', 'Compressor Room']);
    // under Utilities the retired meter is left out as well
    fireEvent.change(within(add).getByRole('combobox', { name: 'Applies to' }), {
      target: { value: 'util' },
    });
    expect(optionNames(within(add).getByRole('combobox', { name: 'Meter' }))).toEqual([
      'Choose a meter',
      'HVAC Plant',
    ]);
    fireEvent.change(within(add).getByRole('combobox', { name: 'Meter' }), {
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
    fireEvent.change(within(c).getByRole('combobox', { name: 'Meter' }), {
      target: { value: 'mtr-11' },
    });
    fireEvent.click(within(c).getByRole('button', { name: /Save demand rule/ }));
    const group = within(c).getByRole('group', { name: 'Demand source' });
    expect(await within(group).findByRole('alert')).toHaveTextContent(
      'pinned meter "mtr-11" is not under the rule node',
    );
  });

  it('shows unresolvedReason on a demand rule whose pinned meter is retired', async () => {
    const reason = 'Pinned meter "mtr-9" is retired';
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
    const picker = within(c).getByRole('combobox', { name: 'Meter' });
    expect(
      within(picker).getByRole('option', { name: 'Old Chiller (not available)' }),
    ).toBeDisabled();
    // the rule without a problem has no warning
    expect(within(await card()).queryByText('Not being checked.')).toBeNull();
  });

  it('shows unresolvedReason on the site demand rule row of the W5 list', async () => {
    const reason = 'no incomer (Total meter) measures the rule node';
    const legacy = mockRules().find((r) => r.kind === 'demand_mdi')!;
    const { qc } = backend('engineer', (method, path, _b, _h) =>
      method === 'GET' && path === '/alarms/rules' ? undefined : undefined,
    );
    const orig = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await orig(input, init);
      if (!String(input).includes('include=all')) return res;
      const body = (await res.json()) as { rules: AlarmRuleV2Dto[] };
      body.rules.push({
        ...body.rules[0]!,
        id: legacy.id,
        legacy: true,
        name: 'Demand',
        unresolvedReason: reason,
      });
      return json(body);
    });
    wrap(qc, <AlarmRulesPage />);
    const row = await screen.findByRole('region', {
      name: 'Demand vs contract MDI rule, Whole site',
    });
    expect(within(row).getByText(reason, { exact: false })).toBeInTheDocument();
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
