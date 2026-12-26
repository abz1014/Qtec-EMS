import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '@/features/setup/testBackend';
import { ReportsEntry } from './ReportsEntry';

// jsdom has no canvas: a real chart throws when it is taken down
vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => <div data-testid="chart" />,
}));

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
        'The server did not answer, so we do not know if this was done. Reload the page and check before you try again.',
      ),
    ).toBeInTheDocument();
    // an error: announced at once, in the error colour, on its own line
    expect(screen.getByRole('alert')).toHaveClass('rep-msg', 'rep-msg-bad');
    expect(await screen.findByRole('button', { name: 'Save' })).toBeEnabled();
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/library/items')).toHaveLength(1);
  });

  it.each([
    ['saved', 200, 'Saved to Saved Reports.'],
    ['refused', 403, 'This run could not be saved.'],
  ])('keyboard focus stays by the Save button when the save is %s', async (_n, status, said) => {
    const { qc } = backend('engineer', (method, path) =>
      status === 403 && method === 'POST' && path === '/library/items'
        ? new Response('{"statusCode":403,"message":"Forbidden"}', { status })
        : undefined,
    );
    wrap(qc, <ReportsEntry />);
    fireEvent.click(await screen.findByRole('button', { name: 'Generate report' }));
    const save = await screen.findByRole('button', { name: 'Save' });
    save.focus();
    fireEvent.click(save);
    const message = await screen.findByText(said);
    // saved: the button stays off, so the message; refused: the button, to press again
    await waitFor(() =>
      expect(document.activeElement).toBe(
        status === 200 ? message : screen.getByRole('button', { name: 'Save' }),
      ),
    );
  });

  it('does not move a person who is elsewhere when the save is answered', async () => {
    let answer: ((r: Response) => void) | undefined;
    const { qc } = backend('engineer', (method, path) =>
      method === 'POST' && path === '/library/items'
        ? (new Promise<Response>((resolve) => {
            answer = resolve;
          }) as unknown as Response)
        : undefined,
    );
    wrap(qc, <ReportsEntry />);
    fireEvent.click(await screen.findByRole('button', { name: 'Generate report' }));
    const save = await screen.findByRole('button', { name: 'Save' });
    save.focus();
    fireEvent.click(save);
    await waitFor(() => expect(answer).toBeDefined());
    const elsewhere = screen.getByRole('button', { name: 'Export CSV' });
    elsewhere.focus();
    expect(document.activeElement).toBe(elsewhere);
    await act(async () => answer!(new Response('{"message":"Forbidden"}', { status: 403 })));
    expect(await screen.findByText('This run could not be saved.')).toBeInTheDocument();
    expect(document.activeElement).toBe(elsewhere);
  });

  it('keeps its own words when the save is refused with 403', async () => {
    const { qc } = backend('engineer', (method, path) =>
      method === 'POST' && path === '/library/items'
        ? new Response('{"statusCode":403,"message":"Forbidden"}', { status: 403 })
        : undefined,
    );
    wrap(qc, <ReportsEntry />);
    fireEvent.click(await screen.findByRole('button', { name: 'Generate report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This run could not be saved.');
    expect(screen.queryByText(/did not answer/)).toBeNull();
  });
});
