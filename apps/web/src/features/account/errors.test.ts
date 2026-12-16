import { describe, expect, it } from 'vitest';
import { ApiError } from '@/shared/api/client';
import { errorText } from './errors';

describe('errorText', () => {
  it('shows the API message for a refused password change (history could not be checked)', () => {
    const message =
      'Could not check your password history. Try again in a minute; if it keeps happening, contact your administrator.';
    const e = new ApiError(503, { statusCode: 503, error: 'Service Unavailable', message }, 'x');
    expect(errorText(e)).toBe(message);
  });

  it('says the server could not be reached for a non-API error', () => {
    expect(errorText(new TypeError('fetch failed'))).toBe('Could not reach the server.');
  });
});
