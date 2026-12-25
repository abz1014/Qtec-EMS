import type { SettingsRepository } from '../app-db/app.repositories';
import type { HierarchyService } from '../hierarchy/hierarchy.service';
import { SettingsService } from './settings.service';

/** SQL Server has no bad-reading guard, so its tolerance is not offered or accepted there. */
describe('SettingsService without the energy guard', () => {
  const save = jest.fn();
  const repo = {
    supportsEnergyGuard: false,
    get: () => Promise.resolve(null),
    save,
  } as unknown as SettingsRepository;
  const sites = { resolveSite: () => Promise.resolve('s1') } as unknown as HierarchyService;
  const service = new SettingsService(repo, sites);

  it('says it is not supported', async () => {
    expect(await service.getSite('s1')).toMatchObject({ energyGuardSupported: false });
  });

  it('refuses to store a tolerance and stores nothing else from that request', async () => {
    await expect(
      service.updateSite('s1', {
        contractMdiKw: 5,
        energyGuardTolerance: 2,
        energyGuardToleranceWas: null,
      }),
    ).rejects.toThrow('not available on SQL Server');
    expect(save).not.toHaveBeenCalled();
  });
});
