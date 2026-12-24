import { BadRequestException } from '@nestjs/common';
import { HeldRow, PgEnergyReviewRepository } from '../app-db/pg-energy-review.repositories';
import type { AppConfig } from '../config';
import { EnergyGuardService, parseHeldId, toHeldEnergy } from './energy-guard.service';

describe('energy guard service', () => {
  const service = new EnergyGuardService(
    {} as PgEnergyReviewRepository,
    { dbEngine: 'mssql' } as AppConfig,
  );

  it('answers 400 on SQL Server, before anything is read', async () => {
    const body = { decision: 'accept' as const, note: 'n' };
    await expect(service.list('open', 'cur_time', {}, 1, 50)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.get('1.2.3')).rejects.toThrow('not available on SQL Server');
    await expect(service.review('1.2.3', body, 'u')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('counts the recount from the decision and says when it is late', () => {
    const at = new Date('2026-12-24T10:00:00Z');
    const row = {
      review_id: '1',
      decision: 'accept',
      reviewed_at: at,
      recount_waiting: true,
      prev_time: at,
      cur_time: at,
      jump_unit: 'kWh',
      held_at: null,
      retired_at: null,
      rejected_us: null,
    } as unknown as HeldRow;
    const expectedBy = '2026-12-24T10:15:00.000Z';
    const after = (minutes: number) =>
      toHeldEnergy(row, at.getTime() + minutes * 60_000).review!.totals;
    expect(after(1)).toEqual({ status: 'pending', expectedBy });
    expect(after(15)).toEqual({ status: 'pending', expectedBy });
    expect(after(16)).toEqual({ status: 'late', expectedBy });
    expect(after(24 * 60)).toEqual({ status: 'late', expectedBy });
    expect(toHeldEnergy({ ...row, recount_waiting: false }, at.getTime()).review!.totals).toEqual({
      status: 'updated',
      expectedBy: null,
    });
  });

  it('reads an id as tag and two times in microseconds', () => {
    expect(parseHeldId('7.1766500000000001.1766500060000000')).toEqual({
      tagId: 7,
      prevUs: '1766500000000001',
      curUs: '1766500060000000',
    });
    for (const bad of ['', '7', '7.1', '0.1.2', 'a.1.2', '7.1.2.3', '7.-1.2']) {
      expect(() => parseHeldId(bad)).toThrow(BadRequestException);
    }
  });
});
