import { QueryClientProvider } from '@tanstack/react-query';
import { createAppQueryClient } from '@/shared/api/background';
import { useState, type ReactNode } from 'react';
import { ThemeProvider } from './theme';

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() =>
    createAppQueryClient({
      defaultOptions: {
        queries: { staleTime: 2000, retry: 1, refetchOnWindowFocus: false },
        // a write is never held for later: offline it fails at once, and is sent again only by the person
        mutations: { networkMode: 'always' },
      },
    }),
  );
  return (
    <ThemeProvider>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeProvider>
  );
}
