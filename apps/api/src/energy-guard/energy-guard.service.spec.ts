import { BadRequestException } from '@nestjs/common';
import { PgEnergyReviewRepository } from '../app-db/pg-energy-review.repositories';
import type { AppConfig } from '../config';
import { EnergyGuardService, parseHeldId } from './energy-guard.service';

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
