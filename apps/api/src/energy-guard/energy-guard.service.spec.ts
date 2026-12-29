import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import type { AppDbService } from '../app-db/app-db.service';
import {
  type MeterReplacementRepository,
  UnsupportedMeterReplacementRepository,
} from '../app-db/meter-replacement.repositories';
import { HeldRow, PgEnergyReviewRepository } from '../app-db/pg-energy-review.repositories';
import type { AppConfig } from '../config';
import { EnergyGuardService, parseHeldId, toHeldEnergy } from './energy-guard.service';

describe('energy guard service', () => {
  const service = new EnergyGuardService(
    {} as PgEnergyReviewRepository,
    { dbEngine: 'mssql' } as AppConfig,
    new UnsupportedMeterReplacementRepository(),
  );

  it('answers 400 on SQL Server, before anything is read', async () => {
    const body = { decision: 'accept' as const, note: 'n', previousValue: 1, currentValue: 2 };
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
      held_again_id: null,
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

  it('never says updated for an accept that is held again', () => {
    const at = new Date('2026-12-24T10:00:00Z');
    const row = {
      review_id: '1',
      decision: 'accept',
      reviewed_at: at,
      recount_waiting: false,
      held_again_id: '1.2.3',
      prev_time: at,
      cur_time: at,
      jump_unit: 'kWh',
      held_at: null,
      retired_at: null,
      rejected_us: null,
    } as unknown as HeldRow;
    const of = (r: Partial<HeldRow>) => toHeldEnergy({ ...row, ...r }, at.getTime()).review!.totals;
    expect(of({}).status).toBe('held_again');
    expect(of({ recount_waiting: true }).status).toBe('pending');
    expect(of({ decision: 'reject' }).status).toBe('updated');
  });

  it('allows for at least one minute between the readings', () => {
    const at = (seconds: number) => new Date(Date.UTC(2026, 11, 24, 10, 0, seconds));
    const allowed = (seconds: number) =>
      toHeldEnergy({
        review_id: null,
        prev_time: at(0),
        cur_time: at(seconds),
        limit_kw: '5000',
        tolerance: '1.5',
        jump_unit: 'kWh',
        held_at: null,
        retired_at: null,
      } as unknown as HeldRow).allowed;
    expect(allowed(20)).toBe(125);
    expect(allowed(60)).toBe(125);
    expect(allowed(120)).toBe(250);
  });

  it.each(['55P03', '57014'])('answers 503 when the database gives %s', async (code) => {
    const db = {
      transaction: () => Promise.reject(Object.assign(new Error('cancelled'), { code })),
    } as unknown as AppDbService;
    const busy = new EnergyGuardService(
      new PgEnergyReviewRepository(db),
      {} as AppConfig,
      new UnsupportedMeterReplacementRepository(),
    );
    const body = { decision: 'accept' as const, note: 'n', previousValue: 1, currentValue: 2 };
    await expect(busy.review('1.2.3', body, 'u')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('tries again after 0.3 s and 0.7 s without keeping a connection, then says busy', async () => {
    jest.useFakeTimers({ now: 0 });
    try {
      let free = 99;
      const tried: number[] = [];
      const db = {
        transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
          tried.push(Date.now());
          const got = tried.length >= free;
          return fn({
            query: async (sql: string) =>
              sql.includes('try_advisory')
                ? [{ got }]
                : sql.includes('ems_energy_review')
                  ? [{ review_id: '9' }]
                  : [{ prev_value: '1', cur_value: '2', prev_text: 'p', cur_text: 'c' }],
            execute: async () => 1,
          });
        },
      } as unknown as AppDbService;
      const repo = new PgEnergyReviewRepository(db);
      const review = () =>
        repo.review(
          { tagId: 1, prevUs: '1', curUs: '2' },
          {
            decision: 'accept',
            wrongReading: null,
            by: 'u',
            note: 'n',
            previousValue: 1,
            currentValue: 2,
          },
        );
      let done: unknown;
      void review().then((r) => (done = r));
      await jest.advanceTimersByTimeAsync(5000);
      expect(done).toBe('busy');
      expect(tried).toEqual([0, 300, 1000]);
      tried.length = 0;
      free = 2;
      void review().then((r) => (done = r));
      await jest.advanceTimersByTimeAsync(5000);
      expect(done).toMatchObject({ reviewId: '9' });
      expect(tried).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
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

describe('energy guard service: the replacement links cannot be read', () => {
  // never "no links": the list and the notes would give an old meter's jumps to the wrong place
  const repo = {
    list: () => Promise.resolve({ rows: [], total: 0 }),
    nodeNames: () => Promise.resolve(new Map()),
    heldInPeriod: () => Promise.resolve({ open: [], waiting: 0 }),
  } as unknown as PgEnergyReviewRepository;
  const service = new EnergyGuardService(
    repo,
    { dbEngine: 'postgres' } as AppConfig,
    {
      list: () => Promise.reject(new Error('links unreadable')),
    } as unknown as MeterReplacementRepository,
  );
  const q = { deviceIds: ['m'], tagKeys: ['e_act_del'], from: new Date(0), to: new Date(1) };

  it('fails the list', async () => {
    await expect(service.list('open', 'cur_time', {}, 1, 50)).rejects.toThrow('links unreadable');
  });

  it('fails the note of a report', async () => {
    await expect(service.reportNotes(q)).rejects.toThrow('links unreadable');
    await expect(service.reportNotesInTime(q)).rejects.toThrow('links unreadable');
  });
});
