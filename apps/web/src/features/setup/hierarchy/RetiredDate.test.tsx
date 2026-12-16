import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '../testBackend';
import { RetiredDate, toLocalInput } from './RetiredDate';

afterEach(() => vi.unstubAllGlobals());

const ui = (retiredAt: string | null) => (
  <RetiredDate deviceId="mtr-10" name="Meter 10" siteId="s1" retiredAt={retiredAt} />
);

describe('RetiredDate (C-4, OD-05)', () => {
  it('toLocalInput writes the local time in the datetime-local format', () => {
    expect(toLocalInput(new Date(2026, 11, 16, 9, 5))).toBe('2026-12-16T09:05');
  });

  it('says a meter with no date is not counted, and an admin can set it', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, ui(null));
    expect(screen.getByTestId('retired-date-mtr-10')).toHaveTextContent(
      'No retirement date: not counted in any total.',
    );
    expect(screen.queryByRole('button', { name: /Clear retirement date/ })).toBeNull();
    fireEvent.change(screen.getByLabelText('Retirement date of Meter 10'), {
      target: { value: '2026-12-10T08:30' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save date for Meter 10' }));
    await waitFor(() =>
      expect(screen.getByTestId('retired-date-mtr-10')).toHaveTextContent('Retired on'),
    );
    const put = calls.find((c) => c.method === 'PUT' && c.path === '/devices/mtr-10/retirement')!;
    expect(screen.getByRole('status')).toHaveTextContent('Retirement date saved.');
    // keyboard focus stays on the date box after Save (not on the page body)
    expect(screen.getByLabelText('Retirement date of Meter 10')).toHaveFocus();
    expect(screen.getByTestId('retired-zone-mtr-10')).toHaveTextContent('Time zone:');
    expect((put.body as { retiredAt: string }).retiredAt).toBe(
      new Date(2026, 11, 10, 8, 30).toISOString(),
    );
  });

  it('an admin can clear a date; a viewer only sees it', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, ui('2026-12-10T03:30:00.000Z'));
    expect(screen.getByTestId('retired-date-mtr-10')).toHaveTextContent('counted in totals before');
    fireEvent.click(screen.getByRole('button', { name: 'Clear retirement date of Meter 10' }));
    await waitFor(() =>
      expect(screen.getByTestId('retired-date-mtr-10')).toHaveTextContent('No retirement date'),
    );
    expect(
      calls.find((c) => c.method === 'PUT' && c.path === '/devices/mtr-10/retirement')!.body,
    ).toEqual({ retiredAt: null });
    expect(screen.getByRole('status')).toHaveTextContent('Retirement date cleared.');
    // the Clear button is gone; focus goes to the date box, not to the page
    expect(screen.getByLabelText('Retirement date of Meter 10')).toHaveFocus();
  });

  it('hides the date form when the server keeps no dates', () => {
    const { qc } = backend('admin');
    wrap(
      qc,
      <RetiredDate
        deviceId="mtr-10"
        name="Meter 10"
        siteId="s1"
        retiredAt={null}
        supported={false}
      />,
    );
    expect(screen.queryByLabelText('Retirement date of Meter 10')).toBeNull();
  });

  it('a viewer sees the date and no controls', () => {
    const { qc } = backend('viewer');
    wrap(qc, ui('2026-12-10T03:30:00.000Z'));
    expect(screen.getByTestId('retired-date-mtr-10')).toHaveTextContent('Retired on');
    expect(screen.queryByLabelText('Retirement date of Meter 10')).toBeNull();
  });
});
