import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { build, type Rollup } from 'vite';

// The owner's one-line meter, and today's small plate beside it, bundled into an empty page, so that the width in
// pixels and the place between two pixels can be chosen. Both are drawn with the values of his picture.

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url)).replaceAll('\\', '/');

export interface MeterShot {
  which: 'owner' | 'small';
  /** width of the meter on screen, px */
  width: number;
  dx?: number;
  dy?: number;
  kw?: number;
  amps?: number;
  kwh?: number;
}

export async function bundleOwnerMeter() {
  const entry = `
    import { createElement as h } from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { OwnerMeter, OwnerMeterDefs } from '${at('../../src/design/faceplate/OwnerMeter.tsx')}';
    import { SmallFaceplate, SmallFaceplateDefs } from '${at('../../src/design/faceplate/SmallFaceplate.tsx')}';
    import { statusProps } from '${at('../../src/design/faceplate/text.ts')}';
    let root;
    window.draw = ({ which, width, dx = 0, dy = 0, kw = 524.06, amps = 812.86, kwh = 9120.4 }) => {
      root ??= createRoot(document.getElementById('root'));
      const k = width / 128;
      const meter = { ...statusProps({ state: 'live' }), name: 'Grid Incomer', kw, amps, kwh,
        energyLabel: 'This shift', notes: '', ghostId: 'g' };
      flushSync(() => root.render(
        h('svg', { width: Math.ceil(width) + 2, height: Math.ceil(85 * k) + 2, style: { '--dg-scale': k, display: 'block' } },
          h('defs', null, which === 'owner' ? h(OwnerMeterDefs, { ghostId: 'g' }) : h(SmallFaceplateDefs, { ghostId: 'g', size: 's' })),
          h('g', { transform: 'translate(' + dx + ' ' + dy + ') scale(' + k + ')' },
            which === 'owner' ? h(OwnerMeter, meter) : h(SmallFaceplate, { ...meter, size: 's' })))));
    };`;
  const out = (await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': '"production"' },
    resolve: {
      alias: {
        '@qtech-ems/contracts': at('../../../../packages/contracts/src/index.ts'),
        '@': at('../../src'),
      },
    },
    esbuild: { jsx: 'automatic' },
    plugins: [
      {
        name: 'meter-entry',
        resolveId: (id) => (id === 'meter-entry' ? '\0meter-entry' : null),
        load: (id) => (id === '\0meter-entry' ? entry : null),
      },
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      // the font goes into the style sheet: the page has no server
      assetsInlineLimit: 1_000_000,
      rollupOptions: {
        input: 'meter-entry',
        output: { format: 'iife', inlineDynamicImports: true },
      },
    },
  })) as Rollup.RollupOutput;
  let script = '';
  let style = '';
  for (const file of out.output) {
    if (file.type === 'chunk') script += file.code;
    else if (file.fileName.endsWith('.css')) style += String(file.source);
  }
  return async (page: Page) => {
    await page.setContent(
      '<!doctype html><body style="margin:0;background:#fff"><div id="root"></div>',
    );
    await page.addStyleTag({ content: style });
    await page.addScriptTag({ content: script });
    await page.evaluate(() =>
      Promise.all(['500', '600', '700'].map((w) => document.fonts.load(`${w} 20px Saira`))),
    );
  };
}

/** Draws the meter and returns its picture, base64 png. */
export async function shoot(page: Page, shot: MeterShot): Promise<string> {
  await page.evaluate((s) => (window as never as { draw: (s: MeterShot) => void }).draw(s), shot);
  return (await page.locator('#root svg').screenshot()).toString('base64');
}
