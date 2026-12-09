import { REPORT_TEMPLATE_IDS, type ReportParams } from '@qtech-ems/contracts';
import { ReportError, type ReportPorts, type ReportTemplate } from '../report.model';
import { mockupModel } from '../report.fixtures';
import { createReportRegistry } from './registry';

const ports: ReportPorts = { now: () => 0 };
const params: ReportParams = {
  template: 'energy_usage',
  sources: [],
  period: 'today',
  rollup: 'day',
  compare: false,
  includeQuality: false,
  options: {},
};

describe('report registry', () => {
  it('answers for all six ids, and a missing template is a stub that returns 422', async () => {
    const reg = createReportRegistry();
    expect(Object.keys(reg).sort()).toEqual([...REPORT_TEMPLATE_IDS].sort());
    for (const id of REPORT_TEMPLATE_IDS) {
      expect(reg[id].id).toBe(id);
      expect(reg[id].label.length).toBeGreaterThan(0);
      const err = await reg[id]
        .build(ports, { ...params, template: id }, new AbortController().signal)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ReportError);
      expect((err as ReportError).status).toBe(422);
    }
  });

  it('uses a registered template instead of the stub, and refuses duplicates', async () => {
    const t: ReportTemplate = {
      id: 'co2',
      label: 'CO2',
      description: 'd',
      build: () => Promise.resolve(mockupModel()),
    };
    const reg = createReportRegistry([t]);
    expect(reg.co2).toBe(t);
    await expect(
      reg.energy_usage.build(ports, params, new AbortController().signal),
    ).rejects.toThrow(ReportError);
    expect(() => createReportRegistry([t, t])).toThrow('twice');
  });
});
