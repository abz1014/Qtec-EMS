import { dbErrorCode, isPermanentDbError } from './db-errors';

describe('isPermanentDbError', () => {
  it('treats Postgres data and constraint errors as permanent', () => {
    for (const code of ['22P02', '22001', '23502', '23503', '23505'])
      expect(isPermanentDbError({ code })).toBe(true);
  });

  it('treats SQL Server conversion, truncation and constraint errors as permanent', () => {
    for (const number of [245, 8152, 515, 547, 2627])
      expect(isPermanentDbError({ number })).toBe(true);
    expect(isPermanentDbError({ originalError: { number: 245 } })).toBe(true);
  });

  it('keeps connection, timeout, deadlock and serialization errors retryable', () => {
    for (const code of ['ECONNRESET', '08006', '40001', '40P01', '57P01', '53300'])
      expect(isPermanentDbError({ code })).toBe(false);
    expect(isPermanentDbError({ number: 1205 })).toBe(false);
    expect(isPermanentDbError(new Error('boom'))).toBe(false);
    expect(isPermanentDbError(null)).toBe(false);
  });

  it('names the code for the log', () => {
    expect(dbErrorCode({ code: '22P02' })).toBe('22P02');
    expect(dbErrorCode({ number: 245 })).toBe('245');
  });
});
