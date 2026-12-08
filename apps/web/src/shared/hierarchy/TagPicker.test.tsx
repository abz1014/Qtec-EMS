import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TagMultiPicker, TagPicker } from './TagPicker';

afterEach(() => vi.unstubAllGlobals());

/** Templates by device id: nothing here is a real meter, the picker only reads what the API says. */
function stubTags(
  byDevice: Record<string, { key: string; unit: string | null }[]>,
  templates?: Record<string, string>,
) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://x').pathname;
    if (templates && path.endsWith('/devices'))
      return new Response(
        JSON.stringify(Object.entries(templates).map(([id, template]) => ({ id, template }))),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    const m = /\/devices\/([^/]+)\/tags$/.exec(new URL(String(input), 'http://x').pathname);
    const id = decodeURIComponent(m?.[1] ?? '');
    asked.push(id);
    const tags = byDevice[id];
    return tags
      ? new Response(JSON.stringify(tags.map((t) => ({ ...t, is_counter: false }))), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      : new Response(JSON.stringify({ statusCode: 404, error: 'Not Found', message: 'no' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
  });
  return asked;
}
const wrap = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {ui}
    </QueryClientProvider>,
  );
const options = (sel: HTMLElement) =>
  within(sel)
    .getAllByRole('option')
    .map((o) => o.textContent);

describe('TagPicker', () => {
  it('lists the union of the scoped templates and nothing else', async () => {
    stubTags({
      a: [
        { key: 'zeta_flow', unit: 'm3/h' },
        { key: 'shared', unit: null },
      ],
      b: [
        { key: 'shared', unit: null },
        { key: 'alpha_temp', unit: 'C' },
      ],
      other: [{ key: 'not_in_scope', unit: null }],
    });
    wrap(<TagPicker deviceIds={['a', 'b']} value="" onChange={() => undefined} />);
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Tag' })).toBeInTheDocument());
    await waitFor(() =>
      expect(options(screen.getByRole('combobox', { name: 'Tag' }))).toEqual([
        'Choose a tag',
        'alpha_temp (C) - 1 of 2 meters',
        'shared',
        'zeta_flow (m3/h) - 1 of 2 meters',
      ]),
    );
  });

  it('reads one device per template, however many meters share it', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [`d${i}`, [{ key: `t${i % 2}`, unit: null }]]),
    );
    const templates = Object.fromEntries(Object.keys(many).map((id, i) => [id, `tpl-${i % 2}`]));
    const asked = stubTags(many, templates);
    wrap(
      <TagPicker deviceIds={[...Object.keys(many), 'd0']} value="" onChange={() => undefined} />,
    );
    await screen.findByRole('option', { name: 't0 - 30 of 60 meters' });
    expect(asked.filter((id) => id !== '')).toHaveLength(2); // two templates, two reads
    expect(screen.getByText('Tags reported by the 60 meters in scope.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('offers "any tag" only when asked, and never calls it unreported', async () => {
    stubTags({ a: [{ key: 'x', unit: null }] });
    wrap(<TagPicker deviceIds={['a']} value="*" onChange={() => undefined} anyOption />);
    await screen.findByRole('option', { name: 'x' });
    expect(screen.getByRole('option', { name: 'Any tag (newest reading)' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Tag' })).toHaveValue('*');
  });

  it('with no device in scope lists nothing and says why', async () => {
    stubTags({});
    wrap(<TagPicker deviceIds={[]} value="" onChange={() => undefined} />);
    expect(await screen.findByText(/No meter is in scope/)).toBeInTheDocument();
    expect(options(screen.getByRole('combobox', { name: 'Tag' }))).toEqual(['Choose a tag']);
  });

  it('keeps a saved tag that no scoped template has, marked, with an error', async () => {
    stubTags({ a: [{ key: 'x', unit: null }] });
    wrap(<TagPicker deviceIds={['a']} value="old_tag" onChange={() => undefined} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /No meter in scope reports this tag/,
    );
    expect(options(screen.getByRole('combobox', { name: 'Tag' }))).toContain(
      'old_tag (not reported)',
    );
  });

  it('reports the chosen key', async () => {
    stubTags({ a: [{ key: 'x', unit: 'kW' }] });
    const onChange = vi.fn();
    wrap(<TagPicker deviceIds={['a']} value="" onChange={onChange} />);
    await screen.findByRole('option', { name: 'x (kW)' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tag' }), { target: { value: 'x' } });
    expect(onChange).toHaveBeenCalledWith('x');
  });
});

describe('TagMultiPicker', () => {
  it('a disabled list stays reachable by keyboard so it can be scrolled (qa axe)', async () => {
    stubTags({ a: [{ key: 'p', unit: null }] });
    wrap(
      <TagMultiPicker
        label="Phase tags"
        deviceIds={['a']}
        value={[]}
        onChange={vi.fn()}
        disabled
      />,
    );
    const box = await screen.findByRole('checkbox', { name: 'p' });
    expect(box.closest('.overflow-auto')).toHaveAttribute('tabindex', '0');
  });
  it('ticks keys up to the maximum', async () => {
    stubTags({ a: ['p', 'q', 'r'].map((key) => ({ key, unit: null })) });
    const onChange = vi.fn();
    wrap(
      <TagMultiPicker
        label="Phase tags"
        deviceIds={['a']}
        value={['p']}
        onChange={onChange}
        max={1}
      />,
    );
    const q = await screen.findByRole('checkbox', { name: 'q' });
    expect(q).toBeDisabled(); // the maximum is reached
    expect(screen.getByRole('checkbox', { name: 'p' })).toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'p' }));
    expect(onChange).toHaveBeenCalledWith([]);
  });
});
