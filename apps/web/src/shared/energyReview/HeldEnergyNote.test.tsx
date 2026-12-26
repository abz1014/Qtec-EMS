import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '@/features/setup/testBackend';
import { HeldEnergyNote } from './HeldEnergyNote';

afterEach(() => vi.unstubAllGlobals());

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const page = (total: number) => json({ items: [], total, page: 1, pageSize: 200 });

/** A site with 1,500 held readings, none on the meters asked for. */
function busySite() {
  const asked: URLSearchParams[] = [];
  const { qc } = backend('engineer');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://x');
      if (!u.pathname.endsWith('/energy-guard/held')) return page(0);
      asked.push(u.searchParams);
      return page(u.searchParams.get('deviceIds') ? 0 : 1500);
    }),
  );
  return { qc, asked };
}

describe('the note for some meters on a busy site (C-1)', () => {
  it('counts the meters drawn, not the site: nothing to say when none of them is held', async () => {
    const { qc, asked } = busySite();
    const said: Array<string | null> = [];
    wrap(qc, <HeldEnergyNote deviceIds={['m1', 'm2']} onText={(t) => said.push(t)} />);
    await waitFor(() => expect(asked.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('held-note')).toBeNull();
    expect(said.filter(Boolean)).toEqual([]);
    expect(asked[0]!.get('deviceIds')).toBe('m1,m2');
  });

  it('asks for no meter at all as nothing to say', async () => {
    const { qc, asked } = busySite();
    wrap(qc, <HeldEnergyNote deviceIds={[]} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('held-note')).toBeNull();
    expect(asked.every((q) => !q.get('from'))).toBe(true);
  });
});

describe('the sentence a CSV gets (C-1)', () => {
  it('says that it could not check, and takes it back when the note goes', async () => {
    const { qc } = backend('engineer');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ message: 'boom' }, 500)),
    );
    const said: Array<string | null> = [];
    const view = wrap(qc, <HeldEnergyNote deviceIds={['m1']} onText={(t) => said.push(t)} />);
    await screen.findByTestId('held-note');
    expect(said.at(-1)).toBe(
      'Could not check for held energy readings when this file was made, so this total may leave energy out.',
    );
    view.unmount();
    expect(said.at(-1)).toBeNull();
  });
});

describe('a check for held readings that gets no answer (C-1)', () => {
  it('warns on screen and in the CSV like a server fault', async () => {
    const { qc } = backend('engineer');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    const said: Array<string | null> = [];
    wrap(qc, <HeldEnergyNote deviceIds={['m1']} onText={(t) => said.push(t)} />);
    expect(await screen.findByTestId('held-note')).toHaveTextContent(
      'Could not check for held energy readings, so this total may leave energy out.',
    );
    expect(said.at(-1)).toBe(
      'Could not check for held energy readings when this file was made, so this total may leave energy out.',
    );
  });
});

describe('no answer to one of the two lists only (C-1)', () => {
  it.each(['/energy-guard/held', '/energy-guard/reviews'])('%s', async (silent) => {
    const { qc } = backend('engineer');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (new URL(String(input), 'http://x').pathname.endsWith(silent))
          throw new TypeError('Failed to fetch');
        return page(0);
      }),
    );
    const said: Array<string | null> = [];
    wrap(qc, <HeldEnergyNote deviceIds={['m1']} onText={(t) => said.push(t)} />);
    expect(await screen.findByTestId('held-note')).toHaveTextContent(
      'Could not check for held energy readings, so this total may leave energy out.',
    );
    expect(said.at(-1)).toBe(
      'Could not check for held energy readings when this file was made, so this total may leave energy out.',
    );
  });
});

describe('the CSV when only one list could be read (C-1)', () => {
  it('says it could not check, and then what it has', async () => {
    const { qc } = backend('engineer', (_m, path) =>
      path === '/energy-guard/held' ? json({ message: 'late' }, 503) : undefined,
    );
    const said: Array<string | null> = [];
    wrap(qc, <HeldEnergyNote onText={(t) => said.push(t)} />);
    await waitFor(() =>
      expect(said.at(-1)).toMatch(
        /^Could not check for held energy readings when this file was made, so this total may leave energy out\. .*not in the totals/,
      ),
    );
  });
});

describe('the note with many meters (C-1)', () => {
  const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

  it.each([
    ['names 1,000 short ids', Array.from({ length: 1000 }, (_, i) => `m${i}`), true],
    ['reads the site past 1,000 meters', Array.from({ length: 1001 }, (_, i) => `m${i}`), false],
    [
      'reads the site when the address would be too long',
      Array.from({ length: 450 }, (_, i) => uuid(i)),
      false,
    ],
  ])('%s', async (_what, ids, named) => {
    const { qc, asked } = busySite();
    wrap(qc, <HeldEnergyNote deviceIds={ids} />);
    await waitFor(() => expect(asked.length).toBeGreaterThan(0));
    expect(asked[0]!.has('deviceIds')).toBe(named);
  });
});
