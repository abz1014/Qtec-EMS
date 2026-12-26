import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorText } from '@/features/account/errors';
import { request } from './client';
import { lostAnswerText } from './lostAnswer';

const LOST =
  'The server did not answer, so we do not know if this was done. Reload the page and check before you try again.';
const OFFLINE = 'No network connection. Nothing was sent. Try again when the connection is back.';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const noAnswer = () =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }),
  );
const answers = (status: number) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('<html>', { status })),
  );
const online = (on: boolean) => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(on);
/** The name the app is opened on; the server PC itself reaches the API without a network. */
const openedOn = (hostname: string) => vi.stubGlobal('location', { hostname });
const failed = (path: string, method?: string): Promise<unknown> =>
  request(path, undefined, method ? { method } : undefined).then(
    () => {
      throw new Error('it did not fail');
    },
    (e: unknown) => e,
  );

describe('the words for a failed write', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s with no answer', async (method) => {
    noAnswer();
    expect(errorText(await failed('/x', method))).toBe(LOST);
  });

  it.each([500, 502])('a write answered %i', async (status) => {
    answers(status);
    expect(errorText(await failed('/x', 'PUT'))).toBe(LOST);
  });

  it('a write tried with no network says nothing was sent', async () => {
    openedOn('ems.plant.example');
    noAnswer();
    online(false);
    const e = await failed('/x', 'POST');
    expect(errorText(e)).toBe(OFFLINE);
    expect(lostAnswerText(e)).toBe(OFFLINE);
  });

  it.each(['localhost', '127.0.0.1', '[::1]'])(
    'on the server PC itself (%s) no network does not mean nothing was sent',
    async (host) => {
      openedOn(host);
      noAnswer();
      online(false);
      expect(errorText(await failed('/x', 'POST'))).toBe(LOST);
    },
  );

  it('a network that goes while the write is under way is a lost answer', async () => {
    const on = online(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        on.mockReturnValue(false);
        throw new TypeError('Failed to fetch');
      }),
    );
    expect(errorText(await failed('/x', 'POST'))).toBe(LOST);
  });

  it('a write is still sent when the browser reports no network (the API may be on this PC)', async () => {
    online(false);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 200 })),
    );
    await expect(request('/x', undefined, { method: 'PUT' })).resolves.toEqual({});
  });

  it('reads and previews keep their words', async () => {
    noAnswer();
    expect(errorText(await failed('/x'))).toBe('Could not reach the server.');
    expect(errorText(await failed('/reports/preview', 'POST'))).toBe('Could not reach the server.');
    online(false);
    expect(errorText(await failed('/x'))).toBe('Could not reach the server.');
    answers(502);
    expect(errorText(await failed('/x'))).toBe('HTTP 502');
  });
});
