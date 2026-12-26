import { EventEmitter } from 'node:events';
import type { FastifyReply } from 'fastify';
import type { HierarchyRepository } from '../app-db/app.repositories';
import { currentQuerySignal } from '../db/query-cancel';
import type { HistoryRepository } from '../history/history.repository';
import type { SettingsService } from '../settings/settings.service';
import { DemandController } from './demand.controller';
import { DemandService } from './demand.service';
import { UnsupportedMeterReplacementRepository } from '../app-db/meter-replacement.repositories';

const node = (id: string, parentId: string | null, kind: string, extra = {}) => ({
  id,
  parentId,
  kind,
  name: id,
  position: 0,
  ...extra,
});

function service(onRead: () => void) {
  let running = 0;
  const seen = { most: 0, reads: 0, signals: new Set<AbortSignal | undefined>() };
  const hierarchy = {
    listSiteIds: async () => ['s1'],
    siteExists: async () => true,
    getCurrent: async () => ({
      nodes: [
        node('plant', null, 'site'),
        node('grid', 'plant', 'supply', { supplyType: 'utility' }),
        node('tx', 'grid', 'transformer'),
        node('m', 'tx', 'meter', { deviceId: 'd1', isTotal: true }),
      ],
    }),
  } as unknown as HierarchyRepository;
  const history = {
    listDevices: async () => [{ id: 'd1', enabled: true }],
    findTags: async () => [{ id: 1, device_id: 'd1', unit: 'kWh', is_counter: true }],
    firstCounterReading: async () => null,
    demandMinutes: async () => {
      seen.reads++;
      seen.signals.add(currentQuerySignal());
      seen.most = Math.max(seen.most, ++running);
      onRead();
      await new Promise((r) => setImmediate(r));
      running--;
      return [];
    },
  } as unknown as HistoryRepository;
  const settings = {
    demandSetup: async () => ({ intervalMin: 30, method: 'fixed' }),
  } as unknown as SettingsService;
  return {
    demand: new DemandService(
      hierarchy,
      history,
      settings,
      new UnsupportedMeterReplacementRepository(),
    ),
    seen,
  };
}

const year = { from: new Date('2025-09-01T00:00:00Z'), to: new Date('2026-09-30T00:00:00Z') };

describe('DemandService month reads', () => {
  it('three at a time over all requests together, not three each', async () => {
    const { demand, seen } = service(() => undefined);
    await Promise.all([demand.demand(year), demand.demand(year), demand.demand(year)]);
    expect(seen.reads).toBe(39);
    expect(seen.most).toBe(3);
  });

  it('a caller that goes away stops being read for; each read carries its signal', async () => {
    const stop = new AbortController();
    const { demand, seen } = service(() => stop.abort());
    await expect(demand.demand(year, new Date(), stop.signal)).rejects.toThrow('cancelled');
    expect(seen.reads).toBeLessThanOrEqual(3);
    expect([...seen.signals]).toEqual([stop.signal]);
  });

  it('the controller aborts when the connection closes before the answer, not after it', async () => {
    for (const writableFinished of [false, true]) {
      const raw = Object.assign(new EventEmitter(), { writableFinished });
      let signal: AbortSignal | undefined;
      const controller = new DemandController({
        demand: async (_q: unknown, _now: unknown, s: AbortSignal) => {
          signal = s;
        },
      } as unknown as DemandService);
      await controller.get({ from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z' }, {
        raw,
      } as unknown as FastifyReply);
      raw.emit('close');
      expect(signal!.aborted).toBe(!writableFinished);
    }
  });
});
