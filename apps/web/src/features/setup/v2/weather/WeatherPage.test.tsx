import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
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
    'Someone changed the location after you opened this page. Nothing was saved. The new location is shown; type your change again.';
  const CLEARED =
    'Someone cleared the location after you opened this page. Nothing was saved. Type your change again.';
  /** Enter in a box: the form is submitted whether or not the button looks off. */
  const enter = () => fireEvent.submit(screen.getByLabelText('Latitude').closest('form')!);
  const settle = () => act(() => new Promise((done) => setTimeout(done, 30)));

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
      // what was typed is dropped: what is shown is what is stored
      await waitFor(() => expect(screen.getByLabelText('Place name')).toHaveValue('Karachi'));
      expect(lat).toHaveValue('24.86');
      expect(off(saveButton())).toBe(true);
      fireEvent.click(saveButton());
      // Enter pressed again, and held
      for (let i = 0; i < 4; i += 1) {
        enter();
        await settle();
      }
      expect(puts()).toEqual([]);
      expect(screen.getByRole('alert')).toHaveTextContent(CHANGED);
    },
  );

  it('Enter pressed twice stores nothing and keeps the refusal', async () => {
    const { changeElsewhere, puts } = shared();
    fireEvent.change(await screen.findByLabelText('Latitude'), { target: { value: '31.6' } });
    await changeElsewhere({ name: 'Karachi', latitude: 24.86, longitude: 67 }, false);
    enter();
    enter();
    expect(await screen.findByRole('alert')).toHaveTextContent(CHANGED);
    enter();
    await settle();
    expect(puts()).toEqual([]);
    expect(screen.getByRole('alert')).toHaveTextContent(CHANGED);
  });

  it('saves nothing when someone else cleared the location meanwhile', async () => {
    let location: typeof OLD | null = { ...OLD };
    const { qc, calls } = backend('engineer', (_m, p) =>
      p === '/weather/location' ? new Response(JSON.stringify({ location })) : undefined,
    );
    wrap(qc, <WeatherPage />);
    fireEvent.change(await screen.findByLabelText('Latitude'), { target: { value: '31.6' } });
    location = null;
    fireEvent.click(saveButton());
    expect(await screen.findByText(CLEARED)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Latitude')).toHaveValue(''));
    enter();
    await settle();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    expect(screen.getByText(CLEARED)).toBeInTheDocument();
  });

  it('a change begun after a reload brought another location is saved', async () => {
    const { changeElsewhere, puts } = shared();
    const lat = await screen.findByLabelText('Latitude');
    await changeElsewhere({ name: 'Karachi', latitude: 24.86, longitude: 67 });
    fireEvent.change(lat, { target: { value: '24.9' } });
    fireEvent.click(saveButton());
    expect(await screen.findByText('Location saved.')).toBeInTheDocument();
    expect(puts()).toEqual([{ name: 'Karachi', latitude: 24.9, longitude: 67 }]);
  });

  /** The first save is stored, but its answer never comes back. */
  const lostAnswer = () => {
    let location: typeof OLD | null = { ...OLD };
    let lose = true;
    const { qc, calls } = backend('engineer', (m, p, body) => {
      if (p !== '/weather/location') return undefined;
      if (m === 'PUT') {
        location = body as typeof OLD;
        if (lose) {
          lose = false;
          return new Response('<html>', { status: 502 });
        }
      }
      return new Response(JSON.stringify({ location }));
    });
    wrap(qc, <WeatherPage />);
    return () => calls.filter((c) => c.method === 'PUT').map((c) => c.body);
  };

  it.each([
    ['change', 'Location saved.'],
    ['clear', 'Location cleared.'],
  ])(
    'after a lost answer for a %s that was stored, Save says so and does not blame someone else',
    async (what, said) => {
      const puts = lostAnswer();
      const lat = await screen.findByLabelText('Latitude');
      if (what === 'change') fireEvent.change(lat, { target: { value: '31.6' } });
      else fireEvent.click(screen.getByRole('button', { name: 'Clear location' }));
      fireEvent.click(saveButton());
      await screen.findByRole('alert');
      fireEvent.click(saveButton());
      expect(await screen.findByText(said)).toBeInTheDocument();
      expect(screen.queryByText(/Someone/)).toBeNull();
      expect(puts()).toHaveLength(1);
    },
  );

  it('a change typed afresh forgets the unanswered save: finding it stored again is not accepted', async () => {
    const SENT = { ...OLD, latitude: 31.6 };
    let location = { ...OLD };
    let lose = true;
    const { qc, calls } = backend('engineer', (m, p, body) => {
      if (p !== '/weather/location') return undefined;
      if (m === 'PUT') {
        location = body as typeof OLD;
        if (lose) {
          lose = false;
          return new Response('<html>', { status: 502 });
        }
      }
      return new Response(JSON.stringify({ location }));
    });
    wrap(qc, <WeatherPage />);
    fireEvent.change(await screen.findByLabelText('Latitude'), { target: { value: '31.6' } });
    fireEvent.click(saveButton());
    await screen.findByRole('alert');
    location = { name: 'Karachi', latitude: 24.86, longitude: 67 };
    fireEvent.click(saveButton());
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Place name')).toHaveValue('Karachi'));
    fireEvent.change(screen.getByLabelText('Longitude'), { target: { value: '68' } });
    // someone puts back the place this person sent before
    location = { ...SENT };
    fireEvent.click(saveButton());
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });

  it('after a lost answer a further change is saved on top of what was stored', async () => {
    const puts = lostAnswer();
    const lat = await screen.findByLabelText('Latitude');
    fireEvent.change(lat, { target: { value: '31.6' } });
    fireEvent.click(saveButton());
    await screen.findByRole('alert');
    fireEvent.change(screen.getByLabelText('Place name'), { target: { value: 'Plant' } });
    fireEvent.click(saveButton());
    expect(await screen.findByText('Location saved.')).toBeInTheDocument();
    expect(puts()).toEqual([
      { name: 'Lahore', latitude: 31.6, longitude: 74.3 },
      { name: 'Plant', latitude: 31.6, longitude: 74.3 },
    ]);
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
