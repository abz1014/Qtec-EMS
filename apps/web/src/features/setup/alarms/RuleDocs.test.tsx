import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlarmRuleDocSchema, type AlarmRuleV2Dto } from '@qtech-ems/contracts';
import { mockRuleDocs, setMockRuleDocs } from '@/shared/api/mock/alarmRuleDocs';
import { json } from '@/shared/api/mock/handlers/types';
import { backend as rawBackend, wrap } from '../testBackend';
import { AlarmRulesPage } from './AlarmRulesPage';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

/** A stored rule document of the mock API. */
function seed(over: Partial<AlarmRuleV2Dto> & { doc: Record<string, unknown> }): AlarmRuleV2Dto {
  const d = over.doc;
  return {
    id: 'rd-1',
    siteId: 'site1',
    name: String(d['name']),
    type: String(d['type']),
    category: 'power_quality',
    enabled: true,
    priority: 'medium',
    scopeNodeId: null,
    revision: 3,
    builtIn: false,
    legacy: false,
    updatedAt: '2026-12-02T09:00:00.000Z',
    ...over,
  };
}
const thresholdDoc = {
  schemaVersion: 1,
  siteId: 'site1',
  type: 'threshold',
  name: 'Voltage high',
  enabled: true,
  priority: 'medium',
  scope: { kind: 'all' },
  delayOnS: 0,
  delayOffS: 0,
  tagKey: 'v_an',
  levels: { hi: { setpoint: 240, priority: 'medium' } },
};
/** Rules to add to the mock store once `backend` has reset it. */
let pendingSeed: AlarmRuleV2Dto[] = [];
const seeded = (docs: AlarmRuleV2Dto[] = [seed({ doc: thresholdDoc })]) => {
  pendingSeed = docs;
};
const backend: typeof rawBackend = (role, override) => {
  const r = rawBackend(role, override);
  setMockRuleDocs([...mockRuleDocs(), ...pendingSeed]);
  pendingSeed = [];
  return r;
};

const add = () => screen.findByRole('region', { name: 'Add a rule' });
const ruleCard = () => screen.findByRole('region', { name: 'Rule Voltage high, Whole site' });
const edit = async () => {
  const c = await ruleCard();
  fireEvent.click(within(c).getByRole('button', { name: 'Edit rule: Voltage high, Whole site' }));
  return c;
};
const field = (root: HTMLElement, name: string) => within(root).getByRole('textbox', { name });
const type = (root: HTMLElement, name: string, value: string): void => {
  fireEvent.change(field(root, name), { target: { value } });
};
const pickTag = async (root: HTMLElement, key: string) => {
  await within(root).findByRole('option', { name: new RegExp(`^${key}( |$)`) });
  fireEvent.change(within(root).getByRole('combobox', { name: 'Tag' }), {
    target: { value: key },
  });
};
const posted = (calls: { method: string; body: unknown }[]) =>
  calls.filter((c) => c.method === 'POST' && (c.body as { type?: string })?.type !== undefined);

describe('creating every rule type', () => {
  /** Minimal valid input per type, typed the way a user does. */
  const cases: [string, string, (r: HTMLElement) => Promise<void> | void, object][] = [
    [
      'threshold',
      'Limit on a tag',
      async (r) => {
        await pickTag(r, 'v_an');
        type(r, 'High (above) setpoint', '245');
      },
      { tagKey: 'v_an', levels: { hi: { setpoint: 245, priority: 'medium' } } },
    ],
    [
      'rate_of_change',
      'Rate of change',
      async (r) => {
        await pickTag(r, 'p_total');
        type(r, 'Change of more than', '40');
      },
      { tagKey: 'p_total', delta: 40, windowS: 10, direction: 'both' },
    ],
    [
      'stale',
      'Stale value',
      async (r) => {
        await pickTag(r, 'p_total');
      },
      { tagKey: 'p_total', maxAgeS: 60 },
    ],
    ['comm_loss', 'Communication loss', () => undefined, {}],
    ['data_health', 'Data health', () => undefined, { minPct: 90, windowMin: 60 }],
    ['counter_reset', 'Counter reset', () => undefined, {}],
    ['pf_min', 'Power factor minimum', () => undefined, { min: 0.9, lagOnly: true }],
    [
      'derived_threshold',
      'Derived limit',
      (r) => type(r, 'High (above) setpoint', '2'),
      { metric: 'v_unbalance', levels: { hi: { setpoint: 2, priority: 'medium' } } },
    ],
  ];
  it.each(cases)('%s: one valid document is posted', async (docType, label, fill, expected) => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const panel = await add();
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Rule type' }), {
      target: { value: docType },
    });
    type(panel, 'Name', `New ${docType}`);
    await fill(panel);
    fireEvent.click(within(panel).getByRole('button', { name: `Add rule: ${label}` }));
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    const body = posted(calls)[0]!.body;
    expect(body).toMatchObject({
      type: docType,
      name: `New ${docType}`,
      siteId: 'site1',
      ...expected,
    });
    // what went over the wire is a document the contract accepts
    expect(AlarmRuleDocSchema.safeParse(body).success).toBe(true);
    expect(await screen.findByText(`Added "New ${docType}".`)).toBeInTheDocument();
    expect(mockRuleDocs().some((r) => r.type === docType && r.name === `New ${docType}`)).toBe(
      true,
    );
  });

  it('keeps Add disabled, with the reason, until the form is valid', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const panel = await add();
    const btn = within(panel).getByRole('button', { name: 'Add rule: Limit on a tag' });
    expect(off(btn)).toBe(true);
    type(panel, 'Name', 'X');
    expect(off(btn)).toBe(true); // no tag, no setpoint
    fireEvent.click(btn);
    expect(posted(calls)).toHaveLength(0);
    // problems show when the user leaves a field, not while typing
    expect(panel.querySelector('.q-err')).toBeNull();
    fireEvent.blur(field(panel, 'Name'));
    await waitFor(() => expect(panel.querySelector('.q-err')).not.toBeNull());
    expect(panel.querySelector('.q-err')).toHaveTextContent('Choose a tag');
  });

  it('scoping to an area narrows the tag list to that area', async () => {
    const { qc } = backend('engineer', (method, path) => {
      if (method !== 'GET') return undefined;
      // one template per meter, so each meter's own tag list is read
      if (path === '/devices')
        return json(
          ['mtr-10', 'mtr-11', 'mtr-12'].map((id) => ({ id, name: id, template: `t-${id}` })),
        );
      const tags: Record<string, string[]> = {
        '/devices/mtr-12/tags': ['hvac_only', 'shared'],
        '/devices/mtr-10/tags': ['main_only', 'shared'],
        '/devices/mtr-11/tags': ['shared'],
      };
      const keys = tags[path];
      return keys ? json(keys.map((key) => ({ key, unit: null, is_counter: false }))) : undefined;
    });
    wrap(qc, <AlarmRulesPage />);
    const panel = await add();
    const names = () =>
      within(within(panel).getByRole('combobox', { name: 'Tag' }))
        .getAllByRole('option')
        .map((o) => o.textContent);
    await waitFor(() =>
      expect(names().some((n) => /^main_only - 1 of \d+ meters$/.test(n!))).toBe(true),
    );
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Applies to' }), {
      target: { value: 'node' },
    });
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Area, feeder or meter' }), {
      target: { value: 'util' },
    });
    await waitFor(() => expect(names()).toEqual(['Choose a tag', 'hvac_only', 'shared']));
  });
});

describe('editing a rule', () => {
  it('opens in place, saves the changed document with If-Match, and keeps "Saved."', async () => {
    seeded();
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await edit();
    const save = within(c).getByRole('button', { name: 'Save rule: Voltage high, Whole site' });
    expect(off(save)).toBe(true); // nothing changed yet
    await within(c).findByRole('option', { name: 'v_an (V)' });
    type(c, 'High (above) setpoint', '250');
    // the button is a new element once it is enabled
    fireEvent.click(within(c).getByRole('button', { name: 'Save rule: Voltage high, Whole site' }));
    await waitFor(() => expect(calls.some((x) => x.method === 'PUT')).toBe(true));
    const put = calls.find((x) => x.method === 'PUT')!;
    expect(put.path).toBe('/alarms/rules/rd-1');
    expect(put.headers.get('If-Match')).toBe('3');
    expect(put.body).toMatchObject({ type: 'threshold', levels: { hi: { setpoint: 250 } } });
    await waitFor(() => expect(mockRuleDocs().find((r) => r.id === 'rd-1')!.revision).toBe(4));
    // the card remounts with the new revision and still says so
    const after = await ruleCard();
    expect(await within(after).findByText('Saved.')).toBeInTheDocument();
  });

  it('shows a 409 as a conflict, says nothing was saved and reloads the rule', async () => {
    seeded();
    let first = true;
    const { qc, calls } = backend('engineer', (method) => {
      if (method !== 'PUT' || !first) return undefined;
      first = false;
      return json(
        {
          statusCode: 409,
          error: 'Conflict',
          message: 'rule was changed by someone else (current revision 9); reload and retry',
          details: { currentRevision: 9 },
        },
        409,
      );
    });
    wrap(qc, <AlarmRulesPage />);
    const c = await edit();
    await within(c).findByRole('option', { name: 'v_an (V)' });
    type(c, 'High (above) setpoint', '251');
    const lists = calls.filter((x) => x.path === '/alarms/rules').length;
    fireEvent.click(within(c).getByRole('button', { name: 'Save rule: Voltage high, Whole site' }));
    const note = await screen.findByText(/Someone else changed this rule \(now revision 9\)/);
    expect(note).toHaveAttribute('role', 'alert');
    expect(note).toHaveTextContent(/Your change was not saved/);
    await waitFor(() =>
      expect(calls.filter((x) => x.path === '/alarms/rules').length).toBeGreaterThan(lists),
    );
    expect(screen.getByText(/Someone else changed this rule/)).toBeInTheDocument();
  });

  it('says so when the newer version was saved under the same name', async () => {
    seeded();
    const { qc } = backend('engineer', (method) =>
      method !== 'PUT'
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
    const c = await edit();
    await within(c).findByRole('option', { name: 'v_an (V)' });
    type(c, 'High (above) setpoint', '251');
    fireEvent.click(within(c).getByRole('button', { name: 'Save rule: Voltage high, Whole site' }));
    expect(
      await screen.findByText(
        'A newer version was saved under your name. Your change may already be stored. Review the differences.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Someone else/)).toBeNull();
  });

  it('a refused delete after a newer save of your own says the rule was not deleted', async () => {
    seeded();
    const { qc } = backend('engineer', (method) =>
      method !== 'DELETE'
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
    const c = await edit();
    fireEvent.click(
      within(c).getByRole('button', { name: 'Delete rule: Voltage high, Whole site' }),
    );
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: 'Delete this rule?' })).getByRole('button', {
        name: 'Delete',
      }),
    );
    expect(
      await screen.findByText(
        'A newer version was saved under your name. The rule was not deleted. Check it and delete it again if you still want to.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Your change may already be stored/)).toBeNull();
  });

  it('asks before deleting, sends If-Match, and moves focus off the vanished button', async () => {
    seeded();
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await edit();
    fireEvent.click(
      within(c).getByRole('button', { name: 'Delete rule: Voltage high, Whole site' }),
    );
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: 'Delete this rule?' })).getByRole('button', {
        name: 'Delete',
      }),
    );
    await waitFor(() => expect(calls.some((x) => x.method === 'DELETE')).toBe(true));
    const del = calls.find((x) => x.method === 'DELETE')!;
    expect(del.path).toBe('/alarms/rules/rd-1');
    expect(del.headers.get('If-Match')).toBe('3');
    await waitFor(() => expect(mockRuleDocs().some((r) => r.id === 'rd-1')).toBe(false));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Rule Voltage high, Whole site' })).toBeNull(),
    );
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { name: 'Rules by tag and meter' }),
    );
  });

  it('a delete that hits a 409 keeps the conflict note', async () => {
    seeded();
    const { qc } = backend('engineer', (method) =>
      method === 'DELETE'
        ? json(
            {
              statusCode: 409,
              error: 'Conflict',
              message: 'changed',
              details: { currentRevision: 4 },
            },
            409,
          )
        : undefined,
    );
    wrap(qc, <AlarmRulesPage />);
    const c = await edit();
    fireEvent.click(
      within(c).getByRole('button', { name: 'Delete rule: Voltage high, Whole site' }),
    );
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
    );
    expect(await screen.findByText(/It was not deleted/)).toHaveTextContent(/now revision 4/);
  });

  it('says whether a rule is off', async () => {
    seeded([seed({ doc: { ...thresholdDoc, enabled: false }, enabled: false })]);
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await ruleCard();
    expect(within(c).getByText(/The rule is off/)).toBeInTheDocument();
  });

  it('shows the engine reason for a rule that cannot be evaluated', async () => {
    const { qc } = backend('engineer', (method, path, _body, _headers, url) =>
      method === 'GET' && path === '/alarms/rules' && url.searchParams.get('include') === 'all'
        ? json({
            siteId: 'site1',
            rules: [{ ...seed({ doc: thresholdDoc }), unresolvedReason: 'no meter in scope' }],
          })
        : undefined,
    );
    wrap(qc, <AlarmRulesPage />);
    const c = await ruleCard();
    expect(within(c).getByText('Not being checked.')).toBeInTheDocument();
    expect(within(c).getByText(/no meter in scope/)).toBeInTheDocument();
  });

  it('flags a saved tag that the scoped templates no longer have and blocks Save', async () => {
    seeded([seed({ doc: { ...thresholdDoc, tagKey: 'gone_tag' } })]);
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await edit();
    expect(await within(c).findAllByText(/No meter in scope reports this tag/)).not.toHaveLength(0);
    expect(within(c).getByRole('option', { name: 'gone_tag (not reported)' })).toBeInTheDocument();
    // even after another change, Save stays off while the tag is unknown
    type(c, 'High (above) setpoint', '251');
    const save = within(c).getByRole('button', { name: 'Save rule: Voltage high, Whole site' });
    expect(off(save)).toBe(true);
    fireEvent.click(save);
    expect(calls.filter((x) => x.method === 'PUT')).toHaveLength(0);
  });

  it('opens a stale rule on "any tag" (*) without calling it unreported, and keeps it on save', async () => {
    seeded([
      seed({
        doc: {
          schemaVersion: 1,
          siteId: 'site1',
          type: 'stale',
          name: 'Any stale',
          enabled: true,
          priority: 'low',
          scope: { kind: 'all' },
          delayOnS: 0,
          delayOffS: 0,
          tagKey: '*',
          maxAgeS: 30,
        },
        name: 'Any stale',
        type: 'stale',
      }),
    ]);
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await screen.findByRole('region', { name: 'Rule Any stale, Whole site' });
    fireEvent.click(within(c).getByRole('button', { name: 'Edit rule: Any stale, Whole site' }));
    const tag = await within(c).findByRole('combobox', { name: 'Tag' });
    await within(c).findByRole('option', { name: 'p_total (kW)' });
    expect(tag).toHaveValue('*');
    expect(within(c).queryByText(/No meter in scope reports/)).toBeNull();
    type(c, 'Not updated for (s)', '45');
    fireEvent.click(within(c).getByRole('button', { name: 'Save rule: Any stale, Whole site' }));
    await waitFor(() => expect(calls.some((x) => x.method === 'PUT')).toBe(true));
    expect(calls.find((x) => x.method === 'PUT')!.body).toMatchObject({ tagKey: '*', maxAgeS: 45 });
  });

  it('does not offer a retired meter as a scope', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const panel = await add();
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Applies to' }), {
      target: { value: 'node' },
    });
    const names = within(within(panel).getByRole('combobox', { name: 'Area, feeder or meter' }))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(names).toContain('HVAC Plant');
    expect(names).not.toContain('Old Chiller');
  });

  it('counts only live meters in "chosen meters" and lists retired or unknown ones, untick-only', async () => {
    seeded([
      seed({
        name: 'Some stale',
        type: 'stale',
        doc: {
          schemaVersion: 1,
          siteId: 'site1',
          type: 'stale',
          name: 'Some stale',
          enabled: true,
          priority: 'low',
          scope: { kind: 'devices', ids: ['mtr-10', 'mtr-9', 'mtr-nope'] },
          delayOnS: 0,
          delayOffS: 0,
          tagKey: '*',
          maxAgeS: 30,
        },
      }),
    ]);
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await screen.findByRole('region', { name: 'Rule Some stale, 1 chosen meter' });
    fireEvent.click(within(c).getByRole('button', { name: /^Edit rule/ }));
    const old = within(c).getByRole('checkbox', { name: 'Old Chiller (retired)' });
    const unk = within(c).getByRole('checkbox', { name: 'mtr-nope (unknown)' });
    expect(old).toBeChecked();
    expect(unk).toBeChecked();
    expect(within(c).getByRole('checkbox', { name: 'Main Incomer' })).toBeChecked();
    fireEvent.click(old);
    fireEvent.click(unk);
    expect(within(c).queryByRole('checkbox', { name: /retired|unknown/ })).toBeNull();
    await within(c).findByRole('option', { name: 'p_total (kW)' });
    fireEvent.click(within(c).getByRole('button', { name: /^Save rule/ }));
    await waitFor(() => expect(calls.some((x) => x.method === 'PUT')).toBe(true));
    expect(calls.find((x) => x.method === 'PUT')!.body).toMatchObject({
      scope: { kind: 'devices', ids: ['mtr-10'] },
    });
  });

  it('labels the power factor deadband default and the percent deadband', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const panel = await add();
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Rule type' }), {
      target: { value: 'pf_min' },
    });
    const db = within(panel).getByRole('combobox', { name: 'Deadband' });
    expect(within(db).getByRole('option', { name: 'Default (0.02)' })).toBeInTheDocument();
    fireEvent.change(db, { target: { value: 'pct' } });
    expect(
      within(panel).getByRole('textbox', { name: 'Deadband (% of the setpoint)' }),
    ).toBeInTheDocument();
  });

  it('fixes the derived limit unit to the metric', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const panel = await add();
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Rule type' }), {
      target: { value: 'derived_threshold' },
    });
    expect(within(panel).queryByRole('textbox', { name: /Unit/ })).toBeNull();
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Value to watch' }), {
      target: { value: 'i_load_pct_max' },
    });
    type(panel, 'Name', 'Load');
    type(panel, 'High (above) setpoint', '90');
    fireEvent.click(within(panel).getByRole('button', { name: /^Add rule/ }));
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    expect(posted(calls)[0]!.body).toMatchObject({ metric: 'i_load_pct_max', unit: '% of rated' });
  });
});

describe.each(['operator', 'viewer'] as const)('%s', (role) => {
  it('sees the rule form read-only with the reason, and nothing is sent', async () => {
    seeded();
    const { qc, calls } = backend(role);
    wrap(qc, <AlarmRulesPage />);
    const c = await ruleCard();
    expect(screen.getByRole('status')).toHaveTextContent(/You can read the rules but not edit/);
    fireEvent.click(within(c).getByRole('button', { name: 'View rule: Voltage high, Whole site' }));
    expect(field(c, 'Name')).toHaveAttribute('readonly');
    expect(field(c, 'High (above) setpoint')).toHaveAttribute('readonly');
    expect(within(c).getByRole('checkbox', { name: 'Rule is on' })).toBeDisabled();
    const save = within(c).getByRole('button', { name: 'Save rule: Voltage high, Whole site' });
    expect(off(save)).toBe(true);
    expect(
      within(c).getByRole('button', { name: 'Delete rule: Voltage high, Whole site' }),
    ).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(save);
    const panel = await add();
    expect(off(within(panel).getByRole('button', { name: 'Add rule: Limit on a tag' }))).toBe(true);
    expect(within(panel).getByRole('combobox', { name: 'Rule type' })).toBeDisabled();
    expect(calls.filter((x) => ['POST', 'PUT', 'DELETE', 'PATCH'].includes(x.method))).toHaveLength(
      0,
    );
  });
});

describe('adding a rule', () => {
  it('sends one rule for a double Enter', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const panel = await add();
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Rule type' }), {
      target: { value: 'comm_loss' },
    });
    type(panel, 'Name', 'Twice');
    const form = within(panel).getByRole('textbox', { name: 'Name' }).closest('form')!;
    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    expect(posted(calls)).toHaveLength(1);
  });
});

describe('saving a rule', () => {
  it('sends one save for a double Enter', async () => {
    seeded();
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage />);
    const c = await edit();
    type(c, 'Name', 'Voltage high 2');
    const form = field(c, 'Name').closest('form')!;
    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    expect(calls.filter((x) => x.method === 'PUT' || x.method === 'PATCH')).toHaveLength(1);
  });
});
