import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/shared/api/client';
import { useLibraryWrites } from './actions';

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
