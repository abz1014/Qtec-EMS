import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/shared/api/client';
import { useLibraryWrites, writeError } from './actions';

const wrap = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

afterEach(() => vi.restoreAllMocks());

describe('duplicate keeps the kind of the item', () => {
  for (const kind of ['alarm_view', 'trend', 'report', 'dashboard'] as const) {
    it(`${kind}`, async () => {
      const doc = { schemaVersion: 1 };
      vi.spyOn(api, 'libraryItem').mockResolvedValue({ id: 'x', kind, doc } as never);
      const create = vi
        .spyOn(api, 'createLibraryItem')
        .mockResolvedValue({ id: 'y', kind } as never);
      const { result } = renderHook(() => useLibraryWrites(), { wrapper: wrap });
      await result.current.copyItem({ id: 'x', name: 'A', apiId: 'x' }, 'Copy of A');
      expect(create).toHaveBeenCalledWith({
        kind,
        scope: 'private',
        name: 'Copy of A',
        folder: '',
        doc,
      });
    });
  }
});

describe('a write whose answer was lost', () => {
  const lost = new TypeError('Failed to fetch');
  it.each([
    ['save', 'saved'],
    ['copy', 'saved'],
    ['delete', 'deleted'],
    ['rename', 'changed'],
  ])('%s does not claim that nothing happened', (verb, did) => {
    expect(writeError(lost, verb)).toBe(
      `The server did not answer. Your change may or may not have been ${did}. Reload the page and check before you try again.`,
    );
  });

  it('a copy whose source could not be read has sent nothing', async () => {
    vi.spyOn(api, 'libraryItem').mockRejectedValue(lost);
    const create = vi.spyOn(api, 'createLibraryItem');
    const { result } = renderHook(() => useLibraryWrites(), { wrapper: wrap });
    const e = await result.current
      .copyItem({ id: 'x', name: 'A', apiId: 'x' }, 'Copy of A')
      .catch((x: unknown) => x);
    expect(writeError(e, 'copy')).toBe('Could not copy this item.');
    expect(create).not.toHaveBeenCalled();
  });
});
