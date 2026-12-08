import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { installChunkReload } from './app/chunkReload';
import { Providers } from './app/providers';
import { createAppRouter } from './app/routes';
import './index.css';

installChunkReload();

async function boot() {
  if (import.meta.env.VITE_MOCK === '1') {
    // Development tool: simulated API + live stream. Not bundled into production builds.
    const { installMock } = await import('./shared/api/mock');
    installMock();
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Providers>
        <RouterProvider router={createAppRouter()} future={{ v7_startTransition: true }} />
      </Providers>
    </StrictMode>,
  );
}

void boot();
