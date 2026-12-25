import { EMPTY_TARIFF } from '@qtech-ems/contracts';
import { CostService } from './cost.service';

/** The one-step save: rates with no energy rates are refused on PostgreSQL (answer 149); SQL Server is frozen. */
describe('CostService.setTariff without energy rates', () => {
  const rates = { ...EMPTY_TARIFF, mdiRatePerKw: 1250 };
  const setup = (supported: boolean) => {
    const settings = { get: jest.fn(async () => EMPTY_TARIFF), set: jest.fn(async () => rates) };
    const versions = { supported, legacySave: jest.fn(async () => rates) };
    const audit = { record: jest.fn() };
    const service = new CostService(
      settings as never,
      {} as never,
      {} as never,
      {} as never,
      versions as never,
      audit as never,
      {} as never,
    );
    return { service, settings, versions };
  };

  it('PostgreSQL: 400 and nothing is written', async () => {
    const { service, versions } = setup(true);
    await expect(service.setTariff(rates, {} as never)).rejects.toThrow(/Enter the energy rates/);
    expect(versions.legacySave).not.toHaveBeenCalled();
  });

  it('SQL Server: saved as before', async () => {
    const { service, settings } = setup(false);
    await expect(service.setTariff(rates, {} as never)).resolves.toEqual(rates);
    expect(settings.set).toHaveBeenCalled();
  });
});
