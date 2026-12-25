import { EMPTY_TARIFF } from '@qtech-ems/contracts';
import { CostService } from './cost.service';

/** The one-step save: closed on PostgreSQL (answer 148); SQL Server is frozen and saves as before. */
describe('CostService.setTariff', () => {
  const rates = { ...EMPTY_TARIFF, mdiRatePerKw: 1250 };
  const setup = (supported: boolean) => {
    const settings = { get: jest.fn(async () => EMPTY_TARIFF), set: jest.fn(async () => rates) };
    const versions = { supported };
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
    return { service, settings };
  };

  it('PostgreSQL: 410 with a message an old page can show, and nothing is written', async () => {
    const { service, settings } = setup(true);
    await expect(service.setTariff(rates, {} as never)).rejects.toMatchObject({
      status: 410,
      message: expect.stringMatching(/reload/i),
    });
    expect(settings.set).not.toHaveBeenCalled();
  });

  it('SQL Server: saved as before', async () => {
    const { service, settings } = setup(false);
    await expect(service.setTariff(rates, {} as never)).resolves.toEqual(rates);
    expect(settings.set).toHaveBeenCalled();
  });
});
