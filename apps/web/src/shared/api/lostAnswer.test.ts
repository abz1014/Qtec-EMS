import { describe, expect, it } from 'vitest';
import { ApiError } from './client';
import { lostAnswerText } from './lostAnswer';

const api = (status: number, message = 'x') => new ApiError(status, null, message);
/** An answer with the API's own JSON body. */
const json = (status: number, message: string) =>
  new ApiError(status, { statusCode: status, error: 'x', message }, message);
const TAIL =
  'did not answer, so we do not know if this was done. Reload the page and check before you try again.';

describe('the words for a write whose answer was lost', () => {
  it.each([
    ['no answer at all', new TypeError('Failed to fetch')],
    ['500 without a clear refusal', api(500)],
    ['502', api(502)],
    ['503 that is not JSON', api(503)],
    ['503 JSON without a message', new ApiError(503, { statusCode: 503 } as never, 'HTTP 503')],
    ['504', api(504)],
    ['505', api(505)],
    ['520 from a proxy', api(520)],
    ['500 as the API words it', json(500, 'Internal server error')],
  ])('%s', (_name, e) => {
    expect(lostAnswerText(e)).toBe(`The server ${TAIL}`);
  });

  it('names the database only when the server says it is the database', () => {
    expect(lostAnswerText(json(503, 'Database unavailable'))).toBe(`The database ${TAIL}`);
  });

  it.each([400, 401, 403, 404, 409, 413, 422, 429, 501])('leaves a %i its own words', (s) => {
    expect(lostAnswerText(api(s))).toBeNull();
  });

  it.each([
    'the alarm queue is busy; try again shortly',
    'the alarm change is applied and audited but not stored yet; reload and check before retrying',
  ])('leaves a 503 the API explains its own words: %s', (message) => {
    expect(lostAnswerText(json(503, message))).toBeNull();
  });

  it('leaves a 500 that says the change was saved its own words', () => {
    expect(lostAnswerText(api(500, 'The change was saved but could not be read back'))).toBeNull();
  });
});
