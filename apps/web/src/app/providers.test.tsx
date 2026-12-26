import { onlineManager, useMutation, useQuery } from '@tanstack/react-query';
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

describe('a page read', () => {
  it('still waits for the network, and is tried once more when it fails', async () => {
    const read = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    function Probe() {
      const q = useQuery({ queryKey: ['x'], queryFn: read, retryDelay: 1 });
      return <p>{q.isError ? 'failed' : q.fetchStatus}</p>;
    }
    onlineManager.setOnline(false);
    render(
      <Providers>
        <Probe />
      </Providers>,
    );
    expect(await screen.findByText('paused')).toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
    await act(async () => onlineManager.setOnline(true));
    expect(await screen.findByText('failed')).toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(2);
  });
});
