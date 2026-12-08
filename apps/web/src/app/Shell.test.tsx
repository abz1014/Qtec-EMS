import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const loaded = vi.hoisted(() => ({ v1: 0 }));
vi.mock('./ShellV1', () => {
  loaded.v1++;
  return { ShellV1: () => <p>legacy shell</p> };
});
vi.mock('./shell/ShellV2', () => ({ ShellV2: () => <p>new shell</p> }));

import { Shell } from './Shell';

afterEach(() => {
  sessionStorage.clear();
  loaded.v1 = 0;
});

function at(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<Shell />}>
          <Route path="*" element={null} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe('Shell on paths outside every tab', () => {
  it('/ uses the redesign shell and never requests the ShellV1 chunk in v2', async () => {
    at('/');
    expect(await screen.findByText('new shell')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 20));
    expect(loaded.v1).toBe(0);
  });

  it('/ still uses the legacy shell under ?ui=v1', async () => {
    at('/?ui=v1');
    await waitFor(() => expect(screen.getByText('legacy shell')).toBeTruthy());
    expect(loaded.v1).toBe(1);
  });
});
