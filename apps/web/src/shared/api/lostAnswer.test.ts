import { describe, expect, it } from 'vitest';
import { ApiError } from './client';
import { lostAnswerText } from './lostAnswer';

const api = (status: number, message = 'x') => new ApiError(status, null, message);
const TAIL =
  'did not answer. Your change may or may not have been saved. Reload the page and check before you try again.';

describe('the words for a write whose answer was lost', () => {
  it.each([
    ['no answer at all', new TypeError('Failed to fetch')],
    ['502', api(502)],
    ['503', api(503)],
    ['504', api(504)],
    ['500 without a clear refusal', api(500)],
  ])('%s', (_name, e) => {
    expect(lostAnswerText(e)).toBe(`The server ${TAIL}`);
  });

  it('names the database only when the server says it is the database', () => {
    expect(lostAnswerText(api(503, 'Database unavailable'))).toBe(`The database ${TAIL}`);
  });

  it('says deleted or changed for those', () => {
    expect(lostAnswerText(api(502), 'deleted')).toContain('may not have been deleted.');
    expect(lostAnswerText(api(502), 'changed')).toContain('may not have been changed.');
  });

  it.each([400, 401, 403, 404, 409, 413, 422, 429])('leaves a %i refusal its own words', (s) => {
    expect(lostAnswerText(api(s))).toBeNull();
  });

  it('leaves a 500 that says the change was saved its own words', () => {
    expect(lostAnswerText(api(500, 'The change was saved but could not be read back'))).toBeNull();
  });
});
