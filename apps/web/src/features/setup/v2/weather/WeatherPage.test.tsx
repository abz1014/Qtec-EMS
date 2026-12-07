import { fireEvent, screen } from '@testing-library/react';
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

  it('viewer sees the location read-only', async () => {
    const { qc, calls } = backend('viewer');
    wrap(qc, <WeatherPage />);
    expect(await screen.findByLabelText('Place name')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: 'Use example Lahore' })).toBeNull();
    expect(off(screen.getByRole('button', { name: 'Save location' }))).toBe(true);
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });
});
