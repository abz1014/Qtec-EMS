import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useLiveConnection } from '@/shared/live/useLive';
import { ThemeProvider } from './theme';

function LiveBoot() {
  useLiveConnection();
  return null;
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { staleTime: 2000, retry: 1, refetchOnWindowFocus: false } },
      }),
  );
  return (
    <ThemeProvider>
      <QueryClientProvider client={client}>
        <LiveBoot />
        {children}
      </QueryClientProvider>
    </ThemeProvider>
  );
}
