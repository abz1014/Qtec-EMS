import { isLoopbackHost, loadConfig, redactDsn } from './config';

describe('config', () => {
  const base = { DATABASE_URL: 'postgres://u:secret@db:5432/ems' };

  it('requires DATABASE_URL', () => {
    expect(() => loadConfig({})).toThrow('DATABASE_URL is required');
  });

  it('defaults to 127.0.0.1:3000', () => {
    expect(loadConfig(base)).toMatchObject({ host: '127.0.0.1', port: 3000, allowRemote: false });
  });

  it('refuses non-loopback hosts unless API_ALLOW_REMOTE=1', () => {
    expect(() => loadConfig({ ...base, API_HOST: '0.0.0.0' })).toThrow(/not a loopback/);
    expect(loadConfig({ ...base, API_HOST: '0.0.0.0', API_ALLOW_REMOTE: '1' }).allowRemote).toBe(
      true,
    );
  });

  it('defaults DB_ENGINE to postgres and rejects other engines', () => {
    expect(loadConfig(base).dbEngine).toBe('postgres');
    expect(loadConfig({ ...base, DB_ENGINE: 'postgres' }).dbEngine).toBe('postgres');
    expect(() => loadConfig({ ...base, DB_ENGINE: 'mssql' })).toThrow(/not supported yet/);
  });

  it('rejects a bad port', () => {
    expect(() => loadConfig({ ...base, API_PORT: 'abc' })).toThrow(/API_PORT/);
    expect(() => loadConfig({ ...base, API_PORT: '70000' })).toThrow(/API_PORT/);
  });

  it('recognises loopback hosts', () => {
    for (const h of ['127.0.0.1', '127.1.2.3', 'localhost', '::1', '[::1]']) {
      expect(isLoopbackHost(h)).toBe(true);
    }
    for (const h of ['0.0.0.0', '::', '10.0.0.5', 'example.com']) {
      expect(isLoopbackHost(h)).toBe(false);
    }
  });

  it('redacts the password', () => {
    expect(redactDsn('postgres://u:secret@db:5432/ems')).toBe('postgres://u:****@db:5432/ems');
    expect(redactDsn('postgres://db/ems')).toBe('postgres://db/ems');
  });
});
