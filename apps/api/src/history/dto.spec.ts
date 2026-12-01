import { BadRequestException } from '@nestjs/common';
import { parseIsoInstant } from '../common/query-reader';
import {
  decodeCursor,
  encodeCursor,
  parseEnergyQuery,
  parseEventsQuery,
  parseTrendQuery,
} from './dto';
import { pickResolution } from './trend.service';

const message = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    return (e as BadRequestException).message;
  }
  throw new Error('expected a BadRequestException');
};

describe('parseIsoInstant', () => {
  it.each([
    ['2025-03-10T00:00:00Z', '2025-03-10T00:00:00.000Z'],
    ['2025-03-10T05:00:00+05:00', '2025-03-10T00:00:00.000Z'],
    ['2025-03-10T05:00:00 05:00', '2025-03-10T00:00:00.000Z'],
    ['2025-03-10T00:00Z', '2025-03-10T00:00:00.000Z'],
    ['2025-03-10T00:00:00.123456Z', '2025-03-10T00:00:00.123Z'],
    ['2024-02-29T12:00:00-03:30', '2024-02-29T15:30:00.000Z'],
  ])('accepts %s', (input, iso) => {
    expect(parseIsoInstant(input)?.toISOString()).toBe(iso);
  });

  it.each([
    '',
    'yesterday',
    '2025-03-10',
    '2025-03-10T00:00:00',
    '2025-02-30T00:00:00Z',
    '2025-13-01T00:00:00Z',
    '2025-03-10T24:00:00Z',
    '2025-03-10T00:60:00Z',
    '2025-03-10T00:00:00+24:00',
    '1969-12-31T23:59:59Z',
    '2025-03-10 00:00:00Z',
  ])('rejects %p', (input) => {
    expect(parseIsoInstant(input)).toBeNull();
  });
});

describe('parseTrendQuery', () => {
  const ok = { from: '2025-03-10T00:00:00Z', to: '2025-03-11T00:00:00Z' };

  it('applies the default maxPoints', () => {
    const q = parseTrendQuery(ok);
    expect(q.maxPoints).toBe(2000);
    expect(q.to.getTime() - q.from.getTime()).toBe(86_400_000);
  });

  it('lists every problem at once', () => {
    const m = message(() => parseTrendQuery({ maxPoints: '3' }));
    expect(m).toContain('from is required');
    expect(m).toContain('to is required');
    expect(m).toContain('maxPoints must be an integer between 10 and 5000');
  });

  it('enforces from < to and the 5 year span', () => {
    expect(message(() => parseTrendQuery({ from: ok.to, to: ok.from }))).toContain('earlier');
    expect(
      message(() => parseTrendQuery({ from: '2018-01-01T00:00:00Z', to: '2025-01-01T00:00:00Z' })),
    ).toContain('5 years');
    expect(() =>
      parseTrendQuery({ from: '2020-01-01T00:00:00Z', to: '2025-01-01T00:00:00Z' }),
    ).not.toThrow();
  });

  it('rejects repeated and non-string parameters', () => {
    expect(message(() => parseTrendQuery({ ...ok, from: [ok.from, ok.from] }))).toContain(
      'from must be given once',
    );
    expect(message(() => parseTrendQuery({ ...ok, maxPoints: { a: 1 } }))).toContain(
      'maxPoints must be a string',
    );
  });
});

describe('parseEnergyQuery', () => {
  const ok = {
    deviceId: 'mtr-10',
    tagKey: 'e_import',
    from: '2025-03-10T00:00:00Z',
    to: '2025-03-11T00:00:00Z',
    grain: 'day',
  };

  it('accepts repeated and comma lists, de-duplicated in order', () => {
    const q = parseEnergyQuery({ ...ok, tagKey: ['b,a', 'b', ' c '] });
    expect(q.tagKeys).toEqual(['b', 'a', 'c']);
    expect(q.deviceIds).toEqual(['mtr-10']);
  });

  it('limits to 50 tag combinations', () => {
    const keys = Array.from({ length: 51 }, (_, i) => `k${i}`);
    expect(message(() => parseEnergyQuery({ ...ok, tagKey: keys }))).toContain('at most 50');
    expect(() => parseEnergyQuery({ ...ok, tagKey: keys.slice(0, 50) })).not.toThrow();
    expect(
      message(() =>
        parseEnergyQuery({ ...ok, deviceId: 'a,b', tagKey: keys.slice(0, 30).join(',') }),
      ),
    ).toContain('combinations');
  });

  it('validates grain and the hourly span cap', () => {
    expect(message(() => parseEnergyQuery({ ...ok, grain: 'year' }))).toContain(
      'grain must be one of hour, day, month',
    );
    expect(
      message(() => parseEnergyQuery({ ...ok, grain: 'hour', to: '2025-06-11T00:00:00Z' })),
    ).toContain('62 days');
  });
});

describe('cursor', () => {
  const c = { time: '2025-03-10T12:00:00.123456Z', id: '00000000-0000-0000-0002-000000000001' };

  it('round-trips and is url-safe base64', () => {
    const text = encodeCursor(c);
    expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(text)).toEqual(c);
  });

  it.each([
    '',
    'not base64!',
    Buffer.from('{}').toString('base64url'),
    Buffer.from('[1,2]').toString('base64url'),
    Buffer.from('["2025-03-10","x"]').toString('base64url'),
    Buffer.from(JSON.stringify([c.time, "x'; DROP TABLE event;--"])).toString('base64url'),
    Buffer.from(JSON.stringify([c.time.replace('.123456', ''), c.id])).toString('base64url'),
    'A'.repeat(500),
  ])('rejects %p', (text) => {
    expect(decodeCursor(text)).toBeNull();
  });
});

describe('parseEventsQuery', () => {
  it('defaults', () => {
    expect(parseEventsQuery({})).toEqual({
      deviceId: undefined,
      kind: undefined,
      from: undefined,
      to: undefined,
      limit: 100,
      cursor: undefined,
    });
  });

  it('decodes a cursor and validates the limit bounds', () => {
    const cursor = {
      time: '2025-03-10T12:00:00.000000Z',
      id: '00000000-0000-0000-0000-000000000001',
    };
    expect(parseEventsQuery({ cursor: encodeCursor(cursor), limit: '500' })).toMatchObject({
      cursor,
      limit: 500,
    });
    expect(message(() => parseEventsQuery({ limit: '0' }))).toContain('between 1 and 500');
    expect(message(() => parseEventsQuery({ limit: '501' }))).toContain('between 1 and 500');
    expect(message(() => parseEventsQuery({ cursor: 'zzz' }))).toContain('cursor is invalid');
  });
});

describe('pickResolution', () => {
  it('mirrors ems_trend', () => {
    expect(pickResolution(2 * 3600, 2000)).toBe('1m');
    expect(pickResolution(2 * 86400, 5000)).toBe('1m');
    expect(pickResolution(2 * 86400, 2000)).toBe('1h');
    expect(pickResolution(30 * 86400, 2000)).toBe('1h');
    expect(pickResolution(60 * 86400, 5000)).toBe('1h');
    expect(pickResolution(61 * 86400, 5000)).toBe('1d');
    expect(pickResolution(365 * 86400, 2000)).toBe('1d');
    expect(pickResolution(2 * 3600, 10)).toBe('1h');
  });
});
