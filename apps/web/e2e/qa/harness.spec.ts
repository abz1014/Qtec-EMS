import { expect, test } from '@playwright/test';
import { auditLayout, findScrollRegions, scrollRegionTo, type LayoutKind } from './layout-audit';

/** Proves each layout detector fires on a known-bad fixture and stays quiet on a clean one (@qa self-test). */
const BAD = `
<style>
  body{margin:0;font:16px sans-serif}
  .clip{width:80px;overflow:hidden;white-space:nowrap}
  .ellipsis{width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
  .box{position:relative;height:30px}
  .a,.b{position:absolute;top:0}
  .a{left:0} .b{left:10px}
  .wide{width:2000px;height:10px;background:#ccc}
  .panel{width:100px;height:30px;border:1px solid #000}
  .out{position:relative;left:150px;white-space:nowrap}
  .cover{position:absolute;left:0;top:200px;width:200px;height:40px;background:#fff;z-index:0}
</style>
<div class="clip" id="clip">This text is much longer than its box and silently clipped</div>
<div class="ellipsis" id="ell">This text is long but intentionally ellipsised</div>
<div class="box"><span class="a">overlapping text A</span><span class="b">overlapping text B</span></div>
<div class="wide"></div>
<div class="panel"><span class="out">sticks out of panel</span></div>
<button id="zero" style="width:0;height:0;padding:0;border:0"></button>
<button id="ghost" style="opacity:0">ghost</button>
<img id="img" src="data:image/png;base64,AAAA" width="20" height="20" alt="">
<button id="under" style="position:absolute;left:0;top:200px;width:120px;height:30px">under</button>
<div class="cover" id="cover">cover</div>
`;

test('@qa layout audit detects known defects', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 800 });
  await page.setContent(BAD);
  await page.waitForTimeout(300);
  const issues = await page.evaluate(auditLayout, 50);
  const kinds = new Set(issues.map((i) => i.kind));
  const expected: LayoutKind[] = [
    'hscroll',
    'clipped-x',
    'text-clipped',
    'text-overlap',
    'outside-parent',
    'zero-size-focusable',
    'invisible-focusable',
    'broken-image',
    'interactive-obscured',
    'font-missing',
  ];
  for (const k of expected) expect(kinds, `detector "${k}" did not fire`).toContain(k);
  // The ellipsised element is intentional and must not be reported.
  expect(
    issues.filter((i) => i.selector.includes('#ell') || i.selector.includes('.ellipsis')),
  ).toEqual([]);
});

test('@qa layout audit is quiet on a clean page', async ({ page }) => {
  await page.setContent(
    '<body style="margin:0;font:16px Inter,sans-serif"><main><h1>Hello</h1><p>All fine here.</p><button>Ok</button></main></body>',
  );
  const issues = (await page.evaluate(auditLayout, 50)).filter((i) => !i.kind.startsWith('font-'));
  expect(issues).toEqual([]);
});

test('@qa layout audit ignores content scrolled out of an inner scroll container, and finds it when scrolled in', async ({
  page,
}) => {
  await page.setViewportSize({ width: 600, height: 400 });
  await page.setContent(`<body style="margin:0;font:16px Inter,sans-serif">
    <header style="position:relative;z-index:5;height:60px;background:#eee"><button id="hdr">Header action</button></header>
    <main id="m" style="height:300px;overflow-y:auto">
      <div style="height:700px"></div>
      <button id="low" style="display:block">Low button</button>
    </main>
  </body>`);
  const hits = async () =>
    (await page.evaluate(auditLayout, 50)).filter((i) => i.kind.startsWith('interactive'));
  expect(await hits()).toEqual([]);
  const regions = await page.evaluate(findScrollRegions);
  expect(regions.map((r) => r.selector)).toContain('main#m');
  const id = regions.find((r) => r.selector === 'main#m')!.id;
  await page.evaluate(scrollRegionTo, [id, 'y', 10_000] as [number, 'x' | 'y', number]);
  expect(await hits()).toEqual([]);
  expect(await page.evaluate(() => document.getElementById('m')!.scrollTop)).toBeGreaterThan(300);
});
