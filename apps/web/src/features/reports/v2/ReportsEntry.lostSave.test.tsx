import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '@/features/setup/testBackend';
import { ReportsEntry } from './ReportsEntry';

afterEach(() => vi.unstubAllGlobals());

describe('saving a report whose answer was lost', () => {
  it('says it may have been saved, keeps the report and sends nothing again', async () => {
    const { qc, calls } = backend('engineer', (method, path) =>
      method === 'POST' && path === '/library/items'
        ? new Response('<html>Bad gateway</html>', { status: 502 })
        : undefined,
    );
    wrap(qc, <ReportsEntry />);
    fireEvent.click(await screen.findByRole('button', { name: 'Generate report' }));
    // "Save" on the parameter card: the run is saved as soon as it is made
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText(
        'The server did not answer. Your change may or may not have been saved. Reload the page and check before you try again.',
      ),
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Save' })).toBeEnabled();
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/library/items')).toHaveLength(1);
  });
});
