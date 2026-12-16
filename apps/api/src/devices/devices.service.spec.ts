import { NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { PgHistoryRepository } from '../history/pg-history.repository';
import { DevicesService } from './devices.service';
import { DeviceIdPipe } from './id.pipe';

describe('DevicesService', () => {
  let query: jest.Mock;
  let service: DevicesService;

  beforeEach(() => {
    query = jest.fn();
    service = new DevicesService(new PgHistoryRepository({ query } as unknown as DbService));
  });

  it('list returns rows from a parameterless query', async () => {
    const rows = [
      { id: 'mtr-10', name: 'M10', template: 't', unit_id: 10, connection: 'tcp1', enabled: true },
    ];
    query.mockResolvedValue(rows);
    await expect(service.list()).resolves.toEqual(rows);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toMatch(
      /FROM device LEFT JOIN app\.device_retirement r .* ORDER BY device\.id/,
    );
  });

  it('get passes the id as a bind parameter, never in the SQL text', async () => {
    query.mockResolvedValue([{ id: "x'; DROP TABLE device;--" }]);
    await service.get("x'; DROP TABLE device;--");
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('$1');
    expect(sql).not.toContain('DROP');
    expect(params).toEqual(["x'; DROP TABLE device;--"]);
  });

  it('get throws NotFound when no row', async () => {
    query.mockResolvedValue([]);
    await expect(service.get('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('tags checks the device first and then queries tags', async () => {
    query
      .mockResolvedValueOnce([{ id: 'mtr-10' }])
      .mockResolvedValueOnce([{ key: 'p_total', unit: 'W', is_counter: false, meta: {} }]);
    await expect(service.tags('mtr-10')).resolves.toHaveLength(1);
    expect(query.mock.calls[1][1]).toEqual(['mtr-10']);
  });

  it('tags of a missing device is NotFound and does not query tags', async () => {
    query.mockResolvedValue([]);
    await expect(service.tags('nope')).rejects.toBeInstanceOf(NotFoundException);
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe('DeviceIdPipe', () => {
  const pipe = new DeviceIdPipe();
  it('accepts valid ids', () => {
    for (const id of ['mtr-10', 'A_b.c-1', 'a'.repeat(64)]) expect(pipe.transform(id)).toBe(id);
  });
  it('rejects invalid ids', () => {
    for (const id of ['', 'a'.repeat(65), 'a b', 'a/b', "a'b", 'é', 'a;b']) {
      expect(() => pipe.transform(id)).toThrow();
    }
  });
});
