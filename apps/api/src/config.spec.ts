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
    expect(
      loadConfig({ ...base, API_HOST: '0.0.0.0', API_ALLOW_REMOTE: '1', TLS_OFFLOAD: '1' })
        .allowRemote,
    ).toBe(true);
  });

  it('AUTH defaults on; off only on a loopback host', () => {
    expect(loadConfig(base).auth).toBe('on');
    expect(loadConfig({ ...base, AUTH: 'off' }).auth).toBe('off');
    expect(loadConfig({ ...base, AUTH: 'OFF', API_HOST: 'localhost' }).auth).toBe('off');
    expect(() =>
      loadConfig({
        ...base,
        AUTH: 'off',
        API_HOST: '0.0.0.0',
        API_ALLOW_REMOTE: '1',
        TLS_OFFLOAD: '1',
      }),
    ).toThrow(/AUTH=off is only allowed on a loopback/);
    expect(() => loadConfig({ ...base, AUTH: 'maybe' })).toThrow(/AUTH must be/);
  });

  it('requires TLS (files or offload) when API_ALLOW_REMOTE=1', () => {
    const remote = { ...base, API_HOST: '0.0.0.0', API_ALLOW_REMOTE: '1' };
    expect(() => loadConfig(remote)).toThrow(/requires TLS_CERT_FILE/);
    expect(loadConfig({ ...remote, TLS_OFFLOAD: '1' })).toMatchObject({ tlsOffload: true });
    expect(loadConfig({ ...remote, TLS_CERT_FILE: 'c.pem', TLS_KEY_FILE: 'k.pem' })).toMatchObject({
      tlsCertFile: 'c.pem',
      tlsKeyFile: 'k.pem',
      tlsOffload: false,
    });
  });

  it('validates TLS file pairing', () => {
    expect(() => loadConfig({ ...base, TLS_CERT_FILE: 'c.pem' })).toThrow(/set together/);
    expect(() => loadConfig({ ...base, TLS_KEY_FILE: 'k.pem' })).toThrow(/set together/);
    expect(() =>
      loadConfig({ ...base, TLS_CERT_FILE: 'c', TLS_KEY_FILE: 'k', TLS_OFFLOAD: '1' }),
    ).toThrow(/cannot be combined/);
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

  it('validates LIVE_URL, ONLINE_THRESHOLD_S and WEB_DIST', () => {
    const c = loadConfig({ ...base, WEB_DIST: '/definitely/missing' });
    expect(c).toMatchObject({
      liveUrl: 'http://127.0.0.1:9108/live/stream',
      onlineThresholdS: 15,
      webDist: undefined,
    });
    expect(loadConfig({ ...base, LIVE_URL: 'off' }).liveUrl).toBeUndefined();
    expect(loadConfig({ ...base, LIVE_URL: 'http://x:1/s' }).liveUrl).toBe('http://x:1/s');
    expect(loadConfig({ ...base, ONLINE_THRESHOLD_S: '30' }).onlineThresholdS).toBe(30);
    expect(() => loadConfig({ ...base, LIVE_URL: 'ftp://x' })).toThrow(/LIVE_URL/);
    for (const bad of ['0', '-1', 'abc', '99999']) {
      expect(() => loadConfig({ ...base, ONLINE_THRESHOLD_S: bad })).toThrow(/ONLINE_THRESHOLD_S/);
    }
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

  it('AUTH=off never combines with a non-loopback host (also with API_ALLOW_REMOTE=1)', () => {
    expect(() =>
      loadConfig({
        ...base,
        AUTH: 'off',
        API_HOST: '0.0.0.0',
        API_ALLOW_REMOTE: '1',
        TLS_OFFLOAD: '1',
      }),
    ).toThrow(/AUTH=off is only allowed on a loopback/);
    expect(loadConfig({ ...base, AUTH: 'off' }).auth).toBe('off');
  });

  it('session timeouts default to 12 h / 7 days and are bounded', () => {
    expect(loadConfig(base)).toMatchObject({
      sessionIdleMs: 12 * 3_600_000,
      sessionAbsoluteMs: 7 * 24 * 3_600_000,
    });
    expect(
      loadConfig({ ...base, SESSION_IDLE_MINUTES: '30', SESSION_ABSOLUTE_HOURS: '24' }),
    ).toMatchObject({
      sessionIdleMs: 30 * 60_000,
      sessionAbsoluteMs: 24 * 3_600_000,
    });
    expect(() => loadConfig({ ...base, SESSION_IDLE_MINUTES: '0' })).toThrow(
      /SESSION_IDLE_MINUTES/,
    );
    expect(() => loadConfig({ ...base, SESSION_ABSOLUTE_HOURS: '9999' })).toThrow(
      /SESSION_ABSOLUTE_HOURS/,
    );
  });

  it('MAX_REPORT_METER_DAYS defaults to 109,800 and can be overridden (owner answer B4)', () => {
    expect(loadConfig(base).maxReportMeterDays).toBe(109_800);
    expect(loadConfig({ ...base, MAX_REPORT_METER_DAYS: '200000' }).maxReportMeterDays).toBe(
      200_000,
    );
    for (const bad of ['0', '-1', '1.5', 'many']) {
      expect(() => loadConfig({ ...base, MAX_REPORT_METER_DAYS: bad })).toThrow(
        /MAX_REPORT_METER_DAYS/,
      );
    }
  });

  it('TRUST_PROXY needs TLS_OFFLOAD and valid addresses; default is not to trust the header', () => {
    expect(loadConfig(base).trustProxy).toBeUndefined();
    expect(() => loadConfig({ ...base, TRUST_PROXY: '127.0.0.1' })).toThrow(/TLS_OFFLOAD/);
    expect(
      loadConfig({ ...base, TLS_OFFLOAD: '1', TRUST_PROXY: 'loopback, 10.0.0.0/8' }).trustProxy,
    ).toEqual(['loopback', '10.0.0.0/8']);
    for (const bad of ['evil', '10.0.0.1/99', '1.2.3.4/8/9', 'true'])
      expect(() => loadConfig({ ...base, TLS_OFFLOAD: '1', TRUST_PROXY: bad })).toThrow(
        /TRUST_PROXY entry/,
      );
  });
});
