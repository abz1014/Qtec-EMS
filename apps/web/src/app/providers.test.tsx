import { onlineManager, useMutation } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Providers } from './providers';

afterEach(() => onlineManager.setOnline(true));

describe('a write while the browser is offline', () => {
  it('fails at once and is never sent later by itself', async () => {
    const send = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    function Probe() {
      const m = useMutation({ mutationFn: send });
      return (
        <>
          <button onClick={() => m.mutate()}>Save</button>
          <p>{m.error ? 'failed' : m.isPaused ? 'held' : 'idle'}</p>
        </>
      );
    }
    render(
      <Providers>
        <Probe />
      </Providers>,
    );
    onlineManager.setOnline(false);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('failed')).toBeInTheDocument();
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => onlineManager.setOnline(true));
    expect(send).toHaveBeenCalledTimes(1);
  });
});
