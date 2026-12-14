import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '@/shared/api/mock/handlers/types';
import { backend, wrap } from '../testBackend';
import { AlarmRulesPage } from './AlarmRulesPage';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const add = () => screen.findByRole('region', { name: 'Add a rule' });
const previewButton = (root: HTMLElement) =>
  within(root).queryByRole('button', { name: /^Preview \(last 7 days\)/ });
const pickType = (root: HTMLElement, value: string) =>
  fireEvent.change(within(root).getByRole('combobox', { name: 'Rule type' }), {
    target: { value },
  });
const typeInto = (root: HTMLElement, name: string, value: string) =>
  fireEvent.change(within(root).getByRole('textbox', { name }), { target: { value } });

async function fillLimit(panel: HTMLElement) {
  pickType(panel, 'threshold');
  typeInto(panel, 'Name', 'Voltage high');
  await within(panel).findByRole('option', { name: /^v_an( |$)/ });
  fireEvent.change(within(panel).getByRole('combobox', { name: 'Tag' }), {
    target: { value: 'v_an' },
  });
  typeInto(panel, 'High (above) setpoint', '245');
}

describe('Preview (last 7 days) in the rule editor (X4.5b)', () => {
  it('posts the typed document to /alarms/rules/preview and says how many alarms it would have raised', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <AlarmRulesPage v2 />);
    const panel = await add();
    await fillLimit(panel);
    fireEvent.click(previewButton(panel)!);
    expect(
      await within(panel).findByText(/^7 alarms would have been raised in the last 7 days\./),
    ).toBeInTheDocument();
    const sent = calls.filter((c) => c.path === '/alarms/rules/preview');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe('POST');
    expect(sent[0]!.body).toMatchObject({
      type: 'threshold',
      name: 'Voltage high',
      tagKey: 'v_an',
    });
    // a dry run: nothing is created
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/alarms/rules')).toHaveLength(0);
    expect(within(panel).getByText(/Estimate from 1-minute min\/max history/)).toBeInTheDocument();
  });

  it('says "1 alarm" in the singular', async () => {
    const { qc } = backend('engineer', (method, path) =>
      method === 'POST' && path === '/alarms/rules/preview'
        ? json({
            count: 1,
            perDevice: [],
            from: '2026-12-04T00:00:00.000Z',
            to: '2026-12-11T00:00:00.000Z',
            devicesEvaluated: 1,
            estimate: true,
            approximations: 'Estimate.',
          })
        : undefined,
    );
    wrap(qc, <AlarmRulesPage v2 />);
    const panel = await add();
    await fillLimit(panel);
    fireEvent.click(previewButton(panel)!);
    expect(
      await within(panel).findByText('1 alarm would have been raised in the last 7 days.'),
    ).toBeInTheDocument();
  });

  it('shows the 422 text for a rule type that cannot be previewed', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage v2 />);
    const panel = await add();
    pickType(panel, 'stale');
    typeInto(panel, 'Name', 'Stale power');
    await within(panel).findByRole('option', { name: /^p_total( |$)/ });
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Tag' }), {
      target: { value: 'p_total' },
    });
    fireEvent.click(previewButton(panel)!);
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      'Preview is not available for this rule type',
    );
  });

  it('is cleared by the next edit', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <AlarmRulesPage v2 />);
    const panel = await add();
    await fillLimit(panel);
    fireEvent.click(previewButton(panel)!);
    await within(panel).findByText(/would have been raised/);
    typeInto(panel, 'High (above) setpoint', '250');
    await waitFor(() =>
      expect(within(panel).queryByText(/would have been raised/)).not.toBeInTheDocument(),
    );
  });

  it('is not offered to a viewer', async () => {
    const { qc } = backend('viewer');
    wrap(qc, <AlarmRulesPage v2 />);
    const panel = await add();
    expect(previewButton(panel)).toBeNull();
  });

  it('cancels the request in flight on an edit, and the next press is not refused as "another preview is running"', async () => {
    const { qc } = backend('engineer');
    const inner = globalThis.fetch;
    const signals: AbortSignal[] = [];
    let busy = 0;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes('/alarms/rules/preview')) return inner(input, init);
      // The API runs one preview at a time: a second one while the first is still open gets 429.
      if (busy > 0)
        return Promise.resolve(
          json(
            {
              statusCode: 429,
              error: 'Too Many Requests',
              message: 'Another rule preview is running',
            },
            429,
          ),
        );
      busy += 1;
      const sig = init!.signal!;
      signals.push(sig);
      return new Promise<Response>((resolve, reject) => {
        sig.addEventListener('abort', () => {
          busy -= 1;
          reject(new DOMException('aborted', 'AbortError'));
        });
        // The first request never answers; later ones are never needed here.
        void resolve;
      });
    });
    wrap(qc, <AlarmRulesPage v2 />);
    const panel = await add();
    await fillLimit(panel);
    fireEvent.click(previewButton(panel)!);
    await waitFor(() => expect(signals).toHaveLength(1));
    // a click while it runs is ignored (aria-disabled), not a second request
    const running = within(panel).getByRole('button', { name: /^Previewing\.\.\./ });
    expect(running).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(running);
    expect(signals).toHaveLength(1);
    typeInto(panel, 'High (above) setpoint', '250');
    expect(signals[0]!.aborted).toBe(true);
    fireEvent.click(previewButton(panel)!);
    await waitFor(() => expect(signals).toHaveLength(2));
    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument();
    expect(signals[1]!.aborted).toBe(false);
  });

  it('keeps the result region in the page and breaks a long id of a meter without a name', async () => {
    const longId = 'mtr-' + 'x'.repeat(80);
    const { qc } = backend('engineer', (method, path) =>
      method === 'POST' && path === '/alarms/rules/preview'
        ? json({
            count: 2,
            perDevice: [{ deviceId: longId, deviceName: null, count: 2 }],
            from: '2026-12-04T00:00:00.000Z',
            to: '2026-12-11T00:00:00.000Z',
            devicesEvaluated: 1,
            estimate: true,
            approximations: 'Estimate.',
          })
        : undefined,
    );
    wrap(qc, <AlarmRulesPage v2 />);
    const panel = await add();
    const live = panel.querySelector('[data-preview-live]')!;
    expect(live).toHaveAttribute('role', 'status');
    expect(live).toBeEmptyDOMElement();
    await fillLimit(panel);
    fireEvent.click(previewButton(panel)!);
    const item = await within(panel).findByText(`${longId}: 2`);
    expect(live).toContainElement(item);
    expect(item.className).toMatch(/break-words/);
  });
});
