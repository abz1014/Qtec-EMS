import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorText, writeErrorText } from '@/features/account/errors';
import { request } from './client';
import { lostAnswerText } from './lostAnswer';

const LOST =
  'The server did not answer, so we do not know if this was done. Reload the page and check before you try again.';
const OFFLINE =
  'No network connection, so this was probably not sent. Check it when the connection is back, before you try again.';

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

  it('a write tried with no network says it was probably not sent', async () => {
    noAnswer();
    online(false);
    const e = await failed('/x', 'POST');
    expect(errorText(e)).toBe(OFFLINE);
    expect(lostAnswerText(e)).toBe(OFFLINE);
  });

  it.each([
    'The database is busy, nothing was saved.',
    'The audit log could not be written, so nothing was saved. Tell your administrator.',
  ])('an account write refused with "%s" is never called possibly saved', async (message) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response(JSON.stringify({ statusCode: 503, message }), { status: 503 }),
      ),
    );
    expect(writeErrorText(await failed('/users', 'POST'))).toBe(message);
  });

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
