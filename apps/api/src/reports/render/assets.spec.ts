import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const api = join(__dirname, '..', '..', '..');
const assets = [
  'reports/assets/fonts/Inter-Regular.ttf',
  'reports/assets/fonts/Inter-SemiBold.ttf',
  'reports/assets/fonts/OFL.txt',
  'reports/assets/logo-qtech-mark.png',
];

describe('report assets and server dependencies', () => {
  it.each(assets)('%s exists under src and is listed in scripts/copy-assets.mjs', (rel) => {
    expect(statSync(join(api, 'src', rel)).size).toBeGreaterThan(1000);
    expect(readFileSync(join(api, 'scripts', 'copy-assets.mjs'), 'utf8')).toContain(`'${rel}'`);
  });

  it('ships the font licence with the fonts', () => {
    const ofl = readFileSync(join(api, 'src', 'reports/assets/fonts/OFL.txt'), 'utf8');
    expect(ofl).toContain('SIL Open Font License');
    expect(existsSync(join(api, 'src', 'reports/assets/fonts/Inter-Regular.ttf'))).toBe(true);
  });

  it('pins the server ECharts to the version the web app uses, and the PDF packages exactly', () => {
    const apiPkg = JSON.parse(readFileSync(join(api, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const webPkg = JSON.parse(readFileSync(join(api, '..', 'web', 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(apiPkg.dependencies.echarts).toBe(webPkg.dependencies.echarts);
    expect(apiPkg.dependencies['svg-to-pdfkit']).toBe('0.1.8');
    for (const name of ['echarts', 'exceljs', 'pdfkit', 'svg-to-pdfkit'])
      expect(apiPkg.dependencies[name]).toMatch(/^\d+\.\d+\.\d+$/); // exact, no range
  });
});
