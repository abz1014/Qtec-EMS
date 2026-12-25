import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '../../testBackend';
import { WeatherPage } from './WeatherPage';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

describe('WeatherPage', () => {
  it('engineer clears, uses the Lahore example, saves and tests the fetch', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <WeatherPage />);
    await screen.findByLabelText('Place name');
    fireEvent.click(screen.getByRole('button', { name: 'Clear location' }));
    expect(screen.getByLabelText('Latitude')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Save location' }));
    expect(await screen.findByText('Location cleared.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')!.body).toBeNull();
    expect(screen.getByText(/Save a location, then test/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Use example Lahore' }));
    expect(screen.getByLabelText('Latitude')).toHaveValue('31.5204');
    fireEvent.click(screen.getByRole('button', { name: 'Save location' }));
    expect(await screen.findByText('Location saved.')).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'PUT')[1]!.body).toEqual({
      name: 'Lahore',
      latitude: 31.5204,
      longitude: 74.3587,
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Test fetch' }));
    expect(await screen.findByTestId('weather-conditions')).toHaveTextContent('Lahore: 31 °C');
  });

  it('rejects a bad latitude inline', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <WeatherPage />);
    fireEvent.change(await screen.findByLabelText('Latitude'), { target: { value: '95' } });
    expect(screen.getByText('Must be between -90 and 90')).toBeInTheDocument();
    expect(off(screen.getByRole('button', { name: 'Save location' }))).toBe(true);
  });

  it('shows a message only when the fetch fails', async () => {
    const { qc } = backend('engineer', (m, p) =>
      m === 'GET' && p === '/weather'
        ? new Response(JSON.stringify({ configured: true, online: false, location: null }), {
            status: 200,
          })
        : m === 'GET' && p === '/weather/location'
          ? new Response(
              JSON.stringify({ location: { name: 'Lahore', latitude: 31.5, longitude: 74.3 } }),
              { status: 200 },
            )
          : undefined,
    );
    wrap(qc, <WeatherPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test fetch' }));
    expect(
      await screen.findByText(/Could not fetch the weather for this location/),
    ).toBeInTheDocument();
  });

  const OLD = { name: 'Lahore', latitude: 31.5, longitude: 74.3 };
  /** A stored location that someone else can change; `calls` holds what this page saves. */
  const shared = () => {
    const server = { location: { ...OLD } };
    const b = backend('engineer', (m, p, body) => {
      if (p !== '/weather/location') return undefined;
      if (m === 'PUT') server.location = body as typeof OLD;
      return new Response(JSON.stringify(server), { status: 200 });
    });
    wrap(b.qc, <WeatherPage />);
    /** Someone else saves, and this page reloads in the background. */
    const changeElsewhere = (patch: Partial<typeof OLD>, reload = true) =>
      act(async () => {
        server.location = { ...server.location, ...patch };
        if (reload) await b.qc.refetchQueries({ queryKey: ['weather', 'location'] });
        await new Promise((done) => setTimeout(done, 20));
      });
    const puts = () => b.calls.filter((c) => c.method === 'PUT').map((c) => c.body);
    return { changeElsewhere, puts };
  };
  const saveButton = () => screen.getByRole('button', { name: 'Save location' });

  it('an untouched form follows a reload and offers no save', async () => {
    const { changeElsewhere, puts } = shared();
    const lat = await screen.findByLabelText('Latitude');
    expect(off(saveButton())).toBe(true);
    await changeElsewhere({ latitude: 24.86 });
    expect(lat).toHaveValue('24.86');
    expect(off(saveButton())).toBe(true);
    fireEvent.click(saveButton());
    expect(puts()).toEqual([]);
  });

  const CHANGED =
    'Someone changed the location after you opened this page. Nothing was saved. Check it and save again.';

  it.each([
    ['not reloaded', false],
    ['reloaded in the background', true],
  ])(
    'saves nothing when someone else changed the location meanwhile (page %s)',
    async (_n, reloaded) => {
      const { changeElsewhere, puts } = shared();
      const lat = await screen.findByLabelText('Latitude');
      fireEvent.change(lat, { target: { value: '31.6' } });
      await changeElsewhere({ name: 'Karachi', latitude: 24.86, longitude: 67 }, reloaded);
      fireEvent.click(saveButton());
      expect(await screen.findByRole('alert')).toHaveTextContent(CHANGED);
      expect(puts()).toEqual([]);
      // what is stored now is shown, with what was typed still on top
      expect(screen.getByLabelText('Place name')).toHaveValue('Karachi');
      expect(lat).toHaveValue('31.6');
      // checked and saved again: this is now a choice
      fireEvent.click(saveButton());
      expect(await screen.findByText('Location saved.')).toBeInTheDocument();
      expect(puts()).toEqual([{ name: 'Karachi', latitude: 31.6, longitude: 67 }]);
    },
  );

  it('saves nothing when someone else cleared the location meanwhile', async () => {
    let location: typeof OLD | null = { ...OLD };
    const { qc, calls } = backend('engineer', (_m, p) =>
      p === '/weather/location' ? new Response(JSON.stringify({ location })) : undefined,
    );
    wrap(qc, <WeatherPage />);
    fireEvent.change(await screen.findByLabelText('Latitude'), { target: { value: '31.6' } });
    location = null;
    fireEvent.click(saveButton());
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    expect(screen.getByLabelText('Place name')).toHaveValue('');
  });

  it('with no network and no answer it says so at once, and nothing is sent later', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <WeatherPage />);
    fireEvent.change(await screen.findByLabelText('Place name'), { target: { value: 'Plant' } });
    const online = globalThis.fetch;
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    onlineManager.setOnline(false);
    try {
      fireEvent.click(saveButton());
      expect(
        await screen.findByText('Could not load the location. Nothing was saved.'),
      ).toBeInTheDocument();
    } finally {
      vi.stubGlobal('fetch', online);
      await act(async () => {
        onlineManager.setOnline(true);
        await new Promise((done) => setTimeout(done, 20));
      });
    }
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('with no network but an API that answers (one PC), the save goes out at once', async () => {
    const { puts } = shared();
    fireEvent.change(await screen.findByLabelText('Place name'), { target: { value: 'Plant' } });
    onlineManager.setOnline(false);
    try {
      fireEvent.click(saveButton());
      expect(await screen.findByText('Location saved.')).toBeInTheDocument();
      expect(puts()).toEqual([{ name: 'Plant', latitude: 31.5, longitude: 74.3 }]);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('a value typed back to the stored one is no change and follows a reload', async () => {
    const { changeElsewhere } = shared();
    const name = await screen.findByLabelText('Place name');
    fireEvent.change(name, { target: { value: 'Plant' } });
    fireEvent.change(name, { target: { value: 'Lahore' } });
    expect(off(saveButton())).toBe(true);
    await changeElsewhere({ name: 'Karachi' });
    expect(name).toHaveValue('Karachi');
  });

  it('keeps what is typed while a save runs', async () => {
    const { puts } = shared();
    const name = await screen.findByLabelText('Place name');
    fireEvent.change(name, { target: { value: 'Plant' } });
    fireEvent.click(saveButton());
    fireEvent.change(name, { target: { value: 'Lahore' } });
    expect(await screen.findByText('Location saved.')).toBeInTheDocument();
    expect(name).toHaveValue('Lahore');
    expect(puts()).toHaveLength(1);
    expect(off(saveButton())).toBe(false);
  });

  it('viewer sees the location read-only', async () => {
    const { qc, calls } = backend('viewer');
    wrap(qc, <WeatherPage />);
    expect(await screen.findByLabelText('Place name')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: 'Use example Lahore' })).toBeNull();
    expect(off(screen.getByRole('button', { name: 'Save location' }))).toBe(true);
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });
});
