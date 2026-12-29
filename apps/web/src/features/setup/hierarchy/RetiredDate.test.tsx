import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '../testBackend';
import { RetiredDate, fromSiteInput, toSiteInput } from './RetiredDate';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const box = () => screen.getByLabelText('Retirement date of Meter 10') as HTMLInputElement;
const save = () => screen.getByRole('button', { name: 'Save date for Meter 10' });

const ui = (retiredAt: string | null) => (
  <RetiredDate deviceId="mtr-10" name="Meter 10" siteId="s1" retiredAt={retiredAt} />
);

describe('RetiredDate (C-4, OD-05)', () => {
  it('writes and reads the datetime-local value on the clock of the given zone', () => {
    const at = new Date('2026-12-16T04:05:00Z');
    expect(toSiteInput(at, 'Asia/Karachi')).toBe('2026-12-16T09:05');
    expect(fromSiteInput('2026-12-16T09:05', 'Asia/Karachi')?.toISOString()).toBe(at.toISOString());
    expect(fromSiteInput('', 'Asia/Karachi')).toBeNull();
  });

  it('a browser in another time zone shows and saves the site time (answer 90)', async () => {
    vi.stubEnv('TZ', 'America/New_York');
    expect(new Date('2026-12-10T00:00:00Z').getTimezoneOffset()).toBe(300);
    const { qc, calls } = backend('admin');
    wrap(qc, ui('2026-12-09T03:30:00.000Z'));
    expect(box().value).toBe('2026-12-09T08:30');
    expect(screen.getByTestId('retired-date-mtr-10')).toHaveTextContent(
      'Retired on 9 Dec 2026, 08:30',
    );
    fireEvent.change(box(), { target: { value: '2026-12-10T08:30' } });
    fireEvent.click(save());
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
      retiredAt: '2026-12-10T03:30:00.000Z',
    });
  });

  it('follows the zone of the site, also one that is not in Karachi', async () => {
    vi.stubEnv('TZ', 'America/New_York');
    const { qc, calls } = backend('admin', (_method, path) =>
      path === '/sites'
        ? Response.json([{ id: 's1', name: 'Site', timezone: 'Europe/London' }])
        : undefined,
    );
    wrap(qc, ui('2026-06-01T08:00:00.000Z'));
    await waitFor(() =>
      expect(screen.getByTestId('retired-zone-mtr-10')).toHaveTextContent('Europe/London'),
    );
    expect(screen.getByTestId('retired-date-mtr-10')).toHaveTextContent(
      'Retired on 1 Jun 2026, 09:00',
    );
    expect(box().value).toBe('2026-06-01T09:00');
    fireEvent.change(box(), { target: { value: '2026-06-01T10:00' } });
    fireEvent.click(save());
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
      retiredAt: '2026-06-01T09:00:00.000Z',
    });
  });

  it('says beside the save button that saving changes past totals', () => {
    const { qc } = backend('admin');
    wrap(qc, ui(null));
    expect(save().parentElement).toHaveTextContent(
      'Saving changes past totals: this meter is counted up to this time.',
    );
  });

  it.each(['viewer', 'operator', 'engineer'] as const)(
    'a %s does not ask for the suggestion (the server would refuse)',
    async (role) => {
      const { qc, calls } = backend(role);
      wrap(qc, ui(null));
      await waitFor(() => expect(calls.some((c) => c.path === '/sites')).toBe(true));
      expect(calls.some((c) => c.path === '/devices/mtr-10/retirement')).toBe(false);
    },
  );

  it('says when there is no good reading, and when it could not be read', async () => {
    const answer = (res: () => Response) =>
      backend('admin', (_m, path) => (path === '/devices/mtr-10/retirement' ? res() : undefined));
    const first = wrap(
      answer(() => Response.json({ deviceId: 'mtr-10', lastGoodAt: null })).qc,
      ui(null),
    );
    expect(await screen.findByText('No good reading found')).toBeInTheDocument();
    first.unmount();
    wrap(answer(() => new Response('{}', { status: 500 })).qc, ui(null));
    expect(await screen.findByText('Could not read the last good reading')).toBeInTheDocument();
    expect(screen.queryByText('No good reading found')).toBeNull();
  });

  it('refuses a date in the future (answer 87)', () => {
    const { qc } = backend('admin');
    wrap(qc, ui(null));
    fireEvent.change(box(), { target: { value: '2099-01-01T00:00' } });
    expect(save()).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('cannot be in the future');
  });

  it('suggests the last good reading; the box stays empty until the admin takes it', async () => {
    const { qc, calls } = backend('admin', (method, path) =>
      method === 'GET' && path === '/devices/mtr-10/retirement'
        ? Response.json({ deviceId: 'mtr-10', lastGoodAt: '2026-12-01T03:15:00.000Z' })
        : undefined,
    );
    wrap(qc, ui(null));
    const use = await screen.findByRole('button', {
      name: 'Use this time: last good reading for Meter 10',
    });
    expect(screen.getByTestId('retired-suggestion-mtr-10')).toHaveTextContent(
      'Last good reading: 1 Dec 2026, 08:15',
    );
    expect(box().value).toBe('');
    expect(save()).toBeDisabled();
    // the words on the button are part of its name (WCAG 2.5.3)
    expect(use.getAttribute('aria-label')).toContain(use.textContent);
    fireEvent.click(use);
    expect(box().value).toBe('2026-12-01T08:15');
    fireEvent.click(save());
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
      retiredAt: '2026-12-01T03:15:00.000Z',
    });
    await waitFor(() => expect(screen.queryByTestId('retired-suggestion-mtr-10')).toBeNull());
  });

  it('each meter is offered its own last reading', async () => {
    const last: Record<string, string> = {
      '/devices/mtr-10/retirement': '2026-12-01T03:15:00.000Z',
      '/devices/mtr-11/retirement': '2026-11-20T10:00:00.000Z',
    };
    const { qc } = backend('admin', (method, path) =>
      method === 'GET' && last[path]
        ? Response.json({ deviceId: path.split('/')[2], lastGoodAt: last[path] })
        : undefined,
    );
    wrap(
      qc,
      <>
        {ui(null)}
        <RetiredDate deviceId="mtr-11" name="Meter 11" siteId="s1" retiredAt={null} />
      </>,
    );
    expect(await screen.findByTestId('retired-suggestion-mtr-10')).toHaveTextContent(
      'Last good reading: 1 Dec 2026, 08:15',
    );
    expect(await screen.findByTestId('retired-suggestion-mtr-11')).toHaveTextContent(
      'Last good reading: 20 Nov 2026, 15:00',
    );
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
    expect((put.body as { retiredAt: string }).retiredAt).toBe('2026-12-10T03:30:00.000Z');
  });

  it('an admin can clear a date; a viewer only sees it', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, ui('2026-12-10T03:30:00.000Z'));
    expect(screen.getByTestId('retired-date-mtr-10')).toHaveTextContent('counted in totals before');
    const clear = () =>
      fireEvent.click(screen.getByRole('button', { name: 'Clear retirement date of Meter 10' }));
    clear();
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'will then not be counted in any total, including past periods.',
    );
    // nothing is sent until the admin confirms (answer 93)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    clear();
    fireEvent.click(screen.getByRole('button', { name: 'Clear date' }));
    await waitFor(() =>
      expect(screen.getByTestId('retired-date-mtr-10')).toHaveTextContent('No retirement date'),
    );
    expect(
      calls.find((c) => c.method === 'PUT' && c.path === '/devices/mtr-10/retirement')!.body,
    ).toEqual({ retiredAt: null });
    expect(screen.getByRole('status')).toHaveTextContent('Retirement date cleared.');
    // the Clear button is gone; focus goes to the date box, not to the page
    expect(screen.getByLabelText('Retirement date of Meter 10')).toHaveFocus();
    expect(box().value).toBe('');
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

  it('an untouched box follows a date changed elsewhere and cannot write the old one back', async () => {
    const { qc, calls } = backend('admin');
    function Page() {
      const [at, setAt] = useState('2026-12-09T03:30:00.000Z');
      return (
        <>
          <button onClick={() => setAt('2026-12-12T03:30:00.000Z')}>reload</button>
          {ui(at)}
        </>
      );
    }
    wrap(qc, <Page />);
    expect(save()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'reload' }));
    await waitFor(() => expect(box().value).toBe('2026-12-12T08:30'));
    expect(screen.getByTestId('retired-date-mtr-10')).toHaveTextContent('12 Dec 2026');
    expect(save()).toBeDisabled();
    fireEvent.change(box(), { target: { value: '2026-12-10T08:30' } });
    expect(save()).toBeEnabled();
    fireEvent.change(box(), { target: { value: '2026-12-12T08:30' } });
    expect(save()).toBeDisabled();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('a viewer sees the date and no controls', () => {
    const { qc } = backend('viewer');
    wrap(qc, ui('2026-12-10T03:30:00.000Z'));
    expect(screen.getByTestId('retired-date-mtr-10')).toHaveTextContent('Retired on');
    expect(screen.queryByLabelText('Retirement date of Meter 10')).toBeNull();
  });
});
