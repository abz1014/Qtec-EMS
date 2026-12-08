import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TAG_PICKER_MAX_DEVICES, TagMultiPicker, TagPicker } from './TagPicker';

afterEach(() => vi.unstubAllGlobals());

/** Templates by device id: nothing here is a real meter, the picker only reads what the API says. */
function stubTags(byDevice: Record<string, { key: string; unit: string | null }[]>) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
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

  it('reads only the scoped devices, once each, and caps the number of reads', async () => {
    const many = Object.fromEntries(
      Array.from({ length: TAG_PICKER_MAX_DEVICES + 5 }, (_, i) => [
        `d${i}`,
        [{ key: `t${i}`, unit: null }],
      ]),
    );
    const asked = stubTags(many);
    wrap(
      <TagPicker deviceIds={[...Object.keys(many), 'd0']} value="" onChange={() => undefined} />,
    );
    await waitFor(() => expect(asked.length).toBe(TAG_PICKER_MAX_DEVICES));
    expect(new Set(asked).size).toBe(TAG_PICKER_MAX_DEVICES);
    expect(await screen.findByText(/Only the first 40 meters were read/)).toBeInTheDocument();
  });

  it('with no device in scope lists nothing and says why', () => {
    stubTags({});
    wrap(<TagPicker deviceIds={[]} value="" onChange={() => undefined} />);
    expect(options(screen.getByRole('combobox', { name: 'Tag' }))).toEqual(['Choose a tag']);
    expect(screen.getByText(/No meter is in scope/)).toBeInTheDocument();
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
