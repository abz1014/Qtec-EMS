import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { freezeMockupClock } from './support/clock';

// G1: the redesign one-line diagram (fixture mode: the mockup's plant, deterministic live values).
const PAGE = '/diagrams/one-line?fixture=mockup&ui=v2';
const TWO = `${PAGE}&fixtureTransformers=2`;

/** The hover texts that carry the values the drawing no longer writes. */
function hoverTexts(svg: Locator) {
  return svg.evaluate((el) => {
    /** The <title> a pointer over this element would show: its own, else that of the nearest group around it. */
    const over = (e: Element | null): string => {
      for (let n = e; n && n !== el; n = n.parentElement) {
        const t = n.querySelector(':scope > title');
        if (t) return t.textContent ?? '';
      }
      return '';
    };
    return {
      supply: over(el.querySelector('[data-testid^="dg-supply-"] text')),
      transformer: over(el.querySelector('[data-testid^="dg-transformer-"] circle')),
      // the main buses and the areas' buses (an area with one drop has its hover line on the wire)
      buses: [...el.querySelectorAll('[data-testid^="dg-bus-"] > path.dg-over')].map(over),
      areaBuses: [...el.querySelectorAll('[data-testid^="dg-gv-"] > path.dg-over')].map(over),
      areas: [...el.querySelectorAll('text.dg-gn')].map(over),
    };
  });
}

/**
 * What lies where on screen, from the real boxes: every plate's three rows, every pair of things that overlap,
 * every wire that runs through a plate, a symbol or words, every plate and symbol that no wire reaches, every
 * value written outside a plate (but the bus titles and a transformer's rating), and the smallest letter and
 * digit in px. The lettering on the generator's screen is part of its picture: it only has to stay inside it.
 */
function read(svg: Locator) {
  return svg.evaluate((el: SVGSVGElement) => {
    const canvas = document.createElement('canvas').getContext('2d')!;
    const words = (t: Element) => {
      const c = t.cloneNode(true) as Element;
      c.querySelectorAll('title').forEach((x) => x.remove());
      return (c.textContent ?? '').trim();
    };
    /** The box of the letters themselves, one line at a time. */
    const ink = (t: SVGTextContentElement) => {
      const f = getComputedStyle(t);
      canvas.font = `${f.fontWeight} ${f.fontSize} ${f.fontFamily}`;
      const m = canvas.measureText(words(t));
      const at = t.getScreenCTM()!;
      const base = at.f + at.d * t.getStartPositionOfChar(0).y;
      const box = t.getBoundingClientRect();
      const top = base - at.d * m.actualBoundingBoxAscent;
      return new DOMRect(box.x, top, box.width, base + at.d * m.actualBoundingBoxDescent - top);
    };
    type Thing = {
      kind: 'plate' | 'breaker' | 'symbol' | 'words';
      name: string;
      box: DOMRect;
      of?: Element;
      /** where its wires join it: every point of one list needs a wire's end */
      ends?: [number, number][];
      /** or one wire's end anywhere at its edge */
      joined?: boolean;
      /** a source's picture: whether paint of the drawing is at a screen point, and its screen px per unit */
      art?: { at: (x: number, y: number) => boolean; px: number };
    };
    const things: Thing[] = [];
    const add = (kind: Thing['kind'], name: string, box: DOMRect) =>
      things.push({ kind, name, box });
    const rows: string[] = [];
    const digits: number[] = [];
    const meters = [...el.querySelectorAll('.dg-meter[data-device]')];
    for (const m of meters) {
      const id = m.getAttribute('data-device')!;
      const plate = m.querySelector('.dg-hit')!.getBoundingClientRect();
      things.push({
        kind: 'plate',
        name: `plate ${id}`,
        box: plate,
        of: m,
      });
      const lit = [...m.querySelectorAll('path[data-row]')];
      const got = lit.map((p) => p.getAttribute('data-row')).join();
      if (got !== 'p,i,e') rows.push(`${id}: ${got || 'no row'}`);
      // the unlit segments under each row's digits have the digits' full height, also where a row reads "----"
      const cells = lit.map((p) => p.previousElementSibling!.getBoundingClientRect());
      for (const [i, c] of cells.entries()) {
        digits.push(c.height);
        const inside =
          c.width > 0 &&
          c.left >= plate.left &&
          c.right <= plate.right + 0.5 &&
          c.top >= plate.top &&
          c.bottom <= plate.bottom + 0.5;
        if (!inside) rows.push(`${id}: row ${i + 1} leaves its plate`);
        if (i && c.top < cells[i - 1]!.bottom - 0.5) rows.push(`${id}: row ${i + 1} over row ${i}`);
      }
    }
    /** The middles of the short sides of a breaker or a transformer. */
    const shortSides = (r: DOMRect): [number, number][] =>
      r.height > r.width
        ? [
            [r.x + r.width / 2, r.top],
            [r.x + r.width / 2, r.bottom],
          ]
        : [
            [r.left, r.y + r.height / 2],
            [r.right, r.y + r.height / 2],
          ];
    for (const b of el.querySelectorAll('g.dg-breaker')) {
      const box = b.getBoundingClientRect();
      const name = `breaker ${b.getAttribute('aria-label')}`;
      things.push({ kind: 'breaker', name, box, ends: shortSides(box) });
    }
    for (const s of el.querySelectorAll('g.dg-equipment')) {
      const box = s.getBoundingClientRect();
      const name = `${s.getAttribute('data-kind')} picture`;
      const shapes = [...s.querySelectorAll<SVGGeometryElement>('path, rect, circle')];
      const painted = (x: number, y: number) =>
        shapes.some((e) => {
          const p = new DOMPoint(x, y).matrixTransform(e.getScreenCTM()!.inverse());
          const style = getComputedStyle(e);
          return (
            (style.fill !== 'none' && e.isPointInFill(p)) ||
            (style.stroke !== 'none' && e.isPointInStroke(p))
          );
        });
      const art = { at: painted, px: (s as SVGGElement).getScreenCTM()!.a };
      things.push({ kind: 'symbol', name, box, joined: true, art });
      for (const t of s.querySelectorAll('text')) {
        const r = t.getBoundingClientRect();
        const mid = r.y + r.height / 2;
        if (r.left < box.left || r.right > box.right || mid < box.top || mid > box.bottom)
          rows.push(`"${words(t)}" leaves the ${name}`);
      }
    }
    for (const g of el.querySelectorAll('g.dg-transformer')) {
      const box = g.getBoundingClientRect();
      things.push({ kind: 'symbol', name: 'transformer symbol', box, ends: shortSides(box) });
    }
    for (const t of el.querySelectorAll('.dg-trend rect'))
      add('symbol', 'voltage arrow', t.getBoundingClientRect());
    const values: string[] = [];
    const busTitles: string[] = [];
    let tags = 0;
    for (const t of el.querySelectorAll('text')) {
      if (t.closest('.fp, .dg-equipment') || !words(t)) continue;
      const busTitle = t.classList.contains('dg-busname');
      if (busTitle) busTitles.push(words(t));
      if (t.classList.contains('dg-tag')) tags += 1;
      const allowed = busTitle
        ? /^(Main|Transformer[^,]*?)( LV)? bus, (\d[\d,]*|—) V$/.test(words(t))
        : !!t.closest('[data-testid^="dg-transformer-"]') && /^[\d,]+ kVA$/.test(words(t));
      const value =
        /\d[\d,.]*\s*(kW|kVA|V|°C)(?![A-Za-z])/.test(words(t)) || words(t).startsWith('—');
      if (busTitle ? !allowed : value && !allowed) values.push(words(t));
      const lines = [...t.querySelectorAll('tspan')];
      for (const line of lines.length ? lines : [t])
        if (words(line)) add('words', `"${words(line)}"`, ink(line));
    }
    const meets = (a: DOMRect, b: DOMRect) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
    const faults: string[] = [];
    for (const [i, a] of things.entries())
      for (const b of things.slice(i + 1))
        if (meets(a.box, b.box)) faults.push(`${a.name} over ${b.name}`);

    // the wires and buses: straight runs (M, H, V), each as wide on screen as its stroke
    let wires = 0;
    const tips: [number, number][] = [];
    const through = new Set<string>();
    for (const p of el.querySelectorAll<SVGPathElement>('path.dg-w, path.dg-bus')) {
      const d = p.getAttribute('d')!;
      const at = p.getScreenCTM()!;
      const half = (parseFloat(getComputedStyle(p).strokeWidth) * at.d) / 2;
      let x = 0;
      let y = 0;
      if (/[^MHV\d\s.,-]/.test(d)) faults.push(`a wire this check cannot read: ${d}`);
      for (const [, cmd, rest] of d.matchAll(/([MHV])([^MHV]*)/g)) {
        const n = rest!
          .trim()
          .split(/[\s,]+/)
          .map(Number);
        const [px, py] = [x, y];
        if (cmd === 'M') [x, y] = [n[0]!, n[1]!];
        else if (cmd === 'H') x = n[0]!;
        else y = n[0]!;
        if (cmd === 'M' || (x === px && y === py)) continue;
        wires += 1;
        tips.push([at.e + at.a * px, at.f + at.d * py], [at.e + at.a * x, at.f + at.d * y]);
        const [x0, x1] = [at.e + at.a * Math.min(px, x), at.e + at.a * Math.max(px, x)];
        const [y0, y1] = [at.f + at.d * Math.min(py, y), at.f + at.d * Math.max(py, y)];
        const run =
          cmd === 'H'
            ? new DOMRect(x0, y0 - half, x1 - x0, 2 * half)
            : new DOMRect(x0 - half, y0, 2 * half, y1 - y0);
        for (const t of things) {
          // a wire ends at the edge of its plate or symbol: only what goes further in counts
          const in_ = t.kind === 'words' ? 0 : t.kind === 'plate' ? 1 : 2 * at.d;
          let b = new DOMRect(
            t.box.x + in_,
            t.box.y + in_,
            t.box.width - 2 * in_,
            t.box.height - 2 * in_,
          );
          // a wire that leaves a source's picture at its right starts on what is drawn there, inside the
          // picture's box, and nothing of the drawing lies further right along it
          const from = at.e + at.a * px;
          const leaves =
            !!t.art &&
            cmd === 'H' &&
            x > px &&
            y0 > t.box.top &&
            y0 < t.box.bottom &&
            from > t.box.left &&
            from <= t.box.right + 0.5;
          if (leaves) {
            const { at: painted, px: unit } = t.art!;
            if (!painted(from - 0.5 * unit, y0))
              faults.push(`wire ${d} starts beside the drawing of ${t.name}`);
            for (let dx = 3 * unit; from + dx < t.box.right; dx += unit)
              if (painted(from + dx, y0)) {
                faults.push(`wire ${d} starts inside the drawing of ${t.name}`);
                break;
              }
            b = new DOMRect(b.x, b.y, from - b.x, b.height);
          }
          // the line through a meter in series with it (main meter, an area's own meter): it enters the middle
          // of the top, leaves the middle of the bottom and is painted under the opaque plate, so is not seen
          const inSeries =
            !!t.of &&
            cmd === 'V' &&
            Math.abs(x0 - (t.box.left + t.box.right) / 2) <= 1 &&
            y0 <= t.box.top + 1 &&
            y1 >= t.box.bottom - 1 &&
            !!(p.compareDocumentPosition(t.of) & Node.DOCUMENT_POSITION_FOLLOWING);
          if (inSeries) through.add(t.name);
          else if (meets(run, b)) faults.push(`wire ${d} through ${t.name}`);
        }
      }
    }
    // every wire reaches its end: within 2 units of the drawing
    const near = 2 * el.getScreenCTM()!.d;
    const touches = (r: DOMRect) =>
      tips.some(
        ([x, y]) =>
          x >= r.left - near && x <= r.right + near && y >= r.top - near && y <= r.bottom + near,
      );
    const open: string[] = [];
    for (const t of things) {
      for (const [x, y] of t.ends ?? [])
        if (!tips.some(([a, b]) => Math.hypot(a - x, b - y) <= near))
          open.push(`${t.name}: no wire at ${x.toFixed(0)},${y.toFixed(0)}`);
      if ((t.kind === 'plate' || t.joined) && !through.has(t.name) && !touches(t.box))
        open.push(`${t.name}: no wire reaches it`);
    }
    const letters = [...el.querySelectorAll<SVGTextElement>('text')]
      .filter((t) => words(t) && !t.closest('.dg-equipment'))
      .map((t) => ({
        px: parseFloat(getComputedStyle(t).fontSize) * t.getScreenCTM()!.d,
        of: words(t),
      }))
      .sort((a, b) => a.px - b.px);
    const kinds = { plate: 0, breaker: 0, symbol: 0, words: 0 };
    for (const t of things) kinds[t.kind] += 1;
    return {
      plates: meters.length,
      rows,
      kinds,
      wires,
      faults,
      open,
      values,
      busTitles,
      buses: el.querySelectorAll('[data-testid^="dg-bus-"]').length,
      tags,
      letter: letters[0]!,
      digit: Math.min(...digits),
    };
  });
}

/** Screen pixels per unit of the drawing: 1 is 100 %. */
const scaleOf = (svg: Locator) =>
  // what the letters are drawn at: the lower of the two sides' scales, each rounded to a whole px
  svg.evaluate((el: SVGSVGElement) => el.getScreenCTM()!.a);

/** The size and the arrangement of the drawing, in its own units: what a value or an alarm must not change. */
const layoutOf = (svg: Locator) =>
  svg.evaluate((el: SVGSVGElement) => ({
    plate: el.getAttribute('data-plate'),
    box: el.getAttribute('viewBox'),
    drawn: el.getAttribute('width'),
    meters: [...el.querySelectorAll('.dg-meter[data-device]')].map((m) => {
      const r = m.querySelector('.dg-hit')!;
      return `${m.getAttribute('data-device')} ${r.getAttribute('x')},${r.getAttribute('y')}`;
    }),
    wires: [...el.querySelectorAll('path.dg-w, path.dg-bus')].map((p) => p.getAttribute('d')),
  }));

/** The same once nothing has moved for half a second (the card is measured and the drawing laid out again). */
async function settled(svg: Locator) {
  let last = '';
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await layoutOf(svg));
        const same = now === last;
        last = now;
        return same;
      },
      { intervals: [500] },
    )
    .toBe(true);
  return layoutOf(svg);
}

/** What the card shows of the drawing without scrolling: meters wholly in view, and what is left to scroll. */
const inCard = (svg: Locator) =>
  svg.evaluate((el) => {
    const a = el.closest('.dg-area')!;
    const v = a.getBoundingClientRect();
    const out = [...el.querySelectorAll('.dg-meter[data-device]')]
      .filter((m) => {
        const r = m.querySelector('.dg-hit')!.getBoundingClientRect();
        return !(
          r.left >= v.left - 0.5 &&
          r.right <= v.left + a.clientWidth + 0.5 &&
          r.top >= v.top - 0.5 &&
          r.bottom <= v.top + a.clientHeight + 0.5
        );
      })
      .map((m) => m.getAttribute('data-device'));
    return {
      out,
      right: a.scrollWidth - a.clientWidth,
      down: a.scrollHeight - a.clientHeight,
    };
  });

interface TreeNode {
  id: string;
  parentId: string | null;
  kind: string;
  deviceId: string | null;
  isTotal: boolean;
}

/**
 * Tab goes: a main meter before what it feeds, then area by area from the left, an area's own meter first, and
 * among meters side by side the left column from the top, then the next one. With two transformers it is said
 * for each branch and for the branches from the left; where the second main meter comes is not decided here.
 */
async function checkTabOrder(page: Page, svg: Locator, meters: number) {
  const nodes: TreeNode[] = await page.evaluate(
    async () => (await (await fetch('/api/v1/hierarchy?siteId=site1')).json()).nodes,
  );
  const boxes = new Map<string, { x: number; y: number }>(
    await svg.evaluate((el) =>
      [...el.querySelectorAll('.dg-meter[data-device]')].map((m) => {
        const r = m.querySelector('.dg-hit')!;
        return [
          m.getAttribute('data-device')!,
          { x: Number(r.getAttribute('x')), y: Number(r.getAttribute('y')) },
        ] as [string, { x: number; y: number }];
      }),
    ),
  );
  const kids = (id: string) => nodes.filter((n) => n.parentId === id);
  const drawn = (n: TreeNode) => n.kind === 'meter' && !!n.deviceId && boxes.has(n.deviceId);
  const leftOf = (ids: string[]) => Math.min(...ids.map((id) => boxes.get(id)!.x));
  const walk = (list: TreeNode[]): string[] => {
    const total = list.find((n) => drawn(n) && n.isTotal);
    const out: string[] = total ? [total.deviceId!] : [];
    let run: string[] = [];
    let left = -Infinity;
    const next = (ids: string[]) => {
      if (!ids.length) return;
      expect(leftOf(ids), `${ids[0]} stands left of what comes before it`).toBeGreaterThan(left);
      left = leftOf(ids);
      out.push(...ids);
    };
    const flush = () => {
      next(
        run.sort((a, b) => boxes.get(a)!.x - boxes.get(b)!.x || boxes.get(a)!.y - boxes.get(b)!.y),
      );
      run = [];
    };
    for (const n of list) {
      if (n === total) continue;
      if (drawn(n)) run.push(n.deviceId!);
      else {
        flush();
        next(walk(kids(n.id)));
      }
    }
    flush();
    return out;
  };
  const transformers = nodes.filter((n) => n.kind === 'transformer');
  // a supply without a transformer (solar, generator) is a branch of its own
  const bare = nodes.filter(
    (n) => n.kind === 'supply' && !kids(n.id).some((k) => k.kind === 'transformer'),
  );
  const roots = transformers.length
    ? [...transformers, ...bare]
    : nodes.filter((n) => n.parentId === null);
  const branches = roots.map((r) => walk(kids(r.id)));
  await page.locator('.dg-area').focus();
  const got: string[] = [];
  for (let i = 0; i < meters; i += 1) {
    await page.keyboard.press('Tab');
    got.push(
      await page.evaluate(
        () =>
          document.activeElement?.closest('.dg-meter')?.getAttribute('data-device') ??
          'not a meter',
      ),
    );
  }
  expect([...got].sort()).toEqual([...branches.flat()].sort());
  expect(got[0]).toBe(branches[0]![0]);
  for (const b of branches) expect(got.filter((id) => b.includes(id))).toEqual(b);
  return got;
}

/** The smallest zoom of every size. */
const SMALLEST = 1;
/** "Fit" alone shrinks below it, down to this, and only where not all is in view at 100 %. */
const FIT_MIN = 0.7;
const RANK = ['s', 'm', 'l'];

/** The rules every drawing keeps, at any window: sizes, rows, letters, and nothing over anything. */
async function checkDrawing(svg: Locator, meters: number, when: string, named = true) {
  await expect(svg.locator('.dg-meter[data-device]')).toHaveCount(meters);
  await svg.page().evaluate(() => document.fonts.ready);
  await settled(svg);
  await expect(svg, when).toHaveAttribute('data-plate', /^(l|m|s)$/);
  // smaller than 100 % only where 100 % does not fit, and never under 70 %; a larger plant scrolls
  const scale = await scaleOf(svg);
  const size = (await svg.getAttribute('data-plate'))!;
  expect(scale, when).toBeGreaterThanOrEqual(FIT_MIN - 0.001);
  if (scale < SMALLEST - 0.001)
    expect(
      await svg.evaluate((el: SVGSVGElement) => {
        const a = el.closest<HTMLElement>('.dg-area')!;
        const box = el.viewBox.baseVal;
        return box.width > a.offsetWidth - 4 || box.height > a.offsetHeight - 4;
      }),
      `${when}: shrunk although 100 % fits`,
    ).toBe(true);
  // letters and digits shrink with the drawing
  const small = Math.min(1, scale);
  const got = await read(svg);
  expect(got.plates, when).toBe(meters);
  expect(got.rows, when).toEqual([]);
  expect(got.kinds.plate, when).toBe(meters);
  expect(got.kinds.breaker, when).toBeGreaterThanOrEqual(meters);
  expect(got.wires, when).toBeGreaterThanOrEqual(meters);
  expect(got.faults, when).toEqual([]);
  // soft, as the letters below: the test fails, and still says what else it finds
  expect.soft(got.open, when).toEqual([]);
  expect(got.values, when).toEqual([]);
  // every bus has its title. Every breaker has its name where the plant stores one; the default mock stores none
  expect(got.busTitles.length, when).toBe(got.buses);
  expect(got.tags, when).toBe(named ? got.kinds.breaker : 0);
  expect.soft(got.letter.px, `${when}: "${got.letter.of}"`).toBeGreaterThanOrEqual(8.99 * small);
  expect(got.digit, when).toBeGreaterThanOrEqual(11.9 * small);
  await expect(svg.locator('.dg-field')).toHaveCount(0);
  // L and M are taken only where the whole tree is then on the card
  if (size !== 's') expect(await inCard(svg), when).toEqual({ out: [], right: 0, down: 0 });
  console.log(
    `${when}: size ${size}, ${(scale * 100).toFixed(0)} %, smallest letter ${got.letter.px.toFixed(1)} px, digits ${got.digit.toFixed(1)} px`,
  );
}

const oneLine = (page: Page) => page.getByRole('group', { name: 'One-line diagram' });

test.describe('v2 one-line diagram', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  test.afterEach(async ({ page }) => {
    // the two-transformer switch is remembered for the tab: clear it
    await page.evaluate(() => sessionStorage.clear()).catch(() => undefined);
  });

  test('draws the plant: utility, transformer, incomer, area buses and live kW', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const svg = page.getByRole('group', { name: 'One-line diagram' });
    await expect(svg).toBeVisible();
    await expect(page.getByTestId('dg-supply-utility')).toContainText('Utility 11 kV');
    await expect(page.getByTestId('dg-transformer-xfmr')).toBeVisible();
    // no value is written beside a symbol, a bus or an area: each one is in the hover text of its own thing
    const titles = await hoverTexts(svg);
    expect(titles.supply).toMatch(/\d\.\d kW/);
    expect(titles.supply).toMatch(/\d °C/);
    // the fixture's transformer has no rating: its hover text is its name alone
    expect(titles.transformer).toBe('Transformer 11/0.4 kV');
    expect(titles.buses.length).toBeGreaterThan(0);
    for (const t of titles.buses) expect(t).toMatch(/\d\.\d V/);
    expect(titles.areaBuses.length).toBeGreaterThan(0);
    for (const t of titles.areaBuses) expect(t).toMatch(/\d\.\d V|no meter online/);
    expect(titles.areaBuses.some((t) => /\d\.\d V/.test(t))).toBe(true);
    expect(titles.areas.length).toBeGreaterThan(0);
    for (const t of titles.areas) expect(t).toMatch(/\d\.\d kW|—/);
    expect(titles.areas.some((t) => /\d\.\d kW/.test(t))).toBe(true);
    // the pointer reaches each bus's hover line: most of its length is under no other drawing (the wires of
    // the drops below a bus cross it)
    const covered = await svg.evaluate((el) =>
      [...el.querySelectorAll('path.dg-over')]
        .filter((p) => {
          p.scrollIntoView({ block: 'center', inline: 'center' });
          const r = p.getBoundingClientRect();
          const at = (i: number) => {
            const x = r.width > r.height ? r.x + (r.width * i) / 10 : r.x + r.width / 2;
            const y = r.width > r.height ? r.y + r.height / 2 : r.y + (r.height * i) / 10;
            const hit = document.elementFromPoint(x, y);
            return !!hit && p.parentElement!.contains(hit);
          };
          return [1, 2, 3, 4, 5, 6, 7, 8, 9].filter(at).length < 5;
        })
        .map((p) => p.parentElement!.getAttribute('data-testid')),
    );
    expect(covered).toEqual([]);
    // retired meter (m12) is not drawn; the 11 live meters are
    await expect(svg.locator('.dg-meter[data-device]')).toHaveCount(11);
    await expect(svg.locator('.dg-meter[data-device="m12"]')).toHaveCount(0);
    await expect(page.locator('[data-testid^="dg-kw-"]').first()).toHaveText(
      /^\d[\d,]*(\.\d{1,2})? kW$/,
    );
    // the offline meter is drawn as such
    await expect(page.locator('.dg-meter.off')).toHaveCount(1);
    // no horizontal page scroll with the library open
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('clicking a meter opens its device page', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const meter = page.locator('.dg-meter[data-device]').nth(3);
    const id = await meter.getAttribute('data-device');
    await meter.locator('.dg-hit').click();
    await expect(page).toHaveURL(new RegExp(`/diagrams/device/${id}`));
  });

  test('hover shows the meter readings; Enter on a focused meter opens it', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const meter = page.locator('.dg-meter[data-device]:not(.off)').nth(2);
    await meter.locator('.dg-hit').hover();
    const tip = page.getByRole('tooltip');
    await expect(tip).toContainText('Voltage L-L');
    await expect(tip).toContainText('Click to open device page');
    const id = await meter.getAttribute('data-device');
    await meter.locator('.dg-hit').focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/diagrams/device/${id}`));
  });

  test('the voltage alarm navigator steps through the alarms', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const nav = page.getByTestId('dg-nav');
    await expect(nav).toContainText('(Most Recent)');
    await page.getByRole('button', { name: 'Older voltage alarm' }).click();
    await expect(nav).toContainText(/Alarm 2 of \d+/);
  });

  test('two transformers draw two branches', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(TWO);
    await expect(page.getByTestId('dg-transformer-xfmr')).toBeVisible();
    await expect(page.getByTestId('dg-transformer-xfmr2')).toBeVisible();
    await expect(page.getByTestId('dg-supply-utility')).toHaveCount(1);
    await expect(page.locator('.dg-meter[data-device]')).toHaveCount(11);
  });

  test('zoom: opens on "Fit", steps by button and by keyboard, is not printed', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const svg = oneLine(page);
    await expect(svg).toBeVisible();
    await settled(svg);
    await expect(page.getByRole('button', { name: 'Fit' })).toHaveAttribute('aria-pressed', 'true');
    const fit = await scaleOf(svg);
    const size = (await svg.getAttribute('data-plate'))!;
    expect(fit).toBeGreaterThanOrEqual(SMALLEST - 0.001);
    expect(fit).toBeLessThanOrEqual(1.2 + 0.001);
    await page.getByRole('button', { name: '100%' }).click();
    expect(await scaleOf(svg)).toBeCloseTo(1, 2);
    // the smallest step is 100 %
    await expect(page.getByRole('button', { name: 'Zoom out' })).toBeDisabled();
    await page.getByRole('region', { name: /plus and minus keys zoom/ }).focus();
    await page.keyboard.press('-');
    expect(await scaleOf(svg)).toBeCloseTo(SMALLEST, 2);
    await page.keyboard.press('0');
    await page.keyboard.press('+');
    await page.keyboard.press('+');
    expect(await scaleOf(svg)).toBeCloseTo(1.5, 2);
    await page.keyboard.press('-');
    expect(await scaleOf(svg)).toBeCloseTo(1.25, 2);
    await page.keyboard.press('0');
    expect(await scaleOf(svg)).toBeCloseTo(1, 2);
    // the buttons themselves work from the keyboard
    await page.getByRole('button', { name: 'Zoom in' }).focus();
    await page.keyboard.press('Enter');
    expect(await scaleOf(svg)).toBeCloseTo(1.25, 2);
    // the steps of the buttons, up to the largest of the size; the size itself stays
    const steps = { l: [1.5, 2, 2.5], m: [1.5, 2, 2.5], s: [1.5, 2, 2.5, 3] }[
      size as 'l' | 'm' | 's'
    ];
    for (const step of steps) {
      await page.getByRole('button', { name: 'Zoom in' }).click();
      expect(await scaleOf(svg)).toBeCloseTo(step, 2);
      await expect(svg).toHaveAttribute('data-plate', size);
    }
    await expect(page.getByRole('button', { name: 'Zoom in' })).toBeDisabled();
    await page.getByRole('button', { name: 'Fit' }).click();
    await settled(svg);
    // "Fit" of the card as it is now: the voltage alarm box may have taken its own row and made the card lower
    const fitNow = await svg.evaluate((el: SVGSVGElement, lo) => {
      const a = el.closest('.dg-area')!;
      const box = el.viewBox.baseVal;
      const s = Math.min((a.clientWidth - 4) / box.width, (a.clientHeight - 4) / box.height, 1.2);
      return Math.max(s, lo);
    }, SMALLEST);
    expect(await scaleOf(svg)).toBeCloseTo(fitNow, 2);
    await expect(page.getByRole('button', { name: 'Fit' })).toHaveAttribute('aria-pressed', 'true');
    if (!(await page.locator('.dg-nav.flow').count())) expect(fitNow).toBeCloseTo(fit, 2);
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.dg-zoom')).toBeHidden();
    await expect(svg).toBeVisible();
  });

  for (const [what, url] of [
    ['one transformer', PAGE],
    ['two transformers', TWO],
  ] as const) {
    test(`the status words outside the plates keep clear of everything, ${what}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1366, height: 768 });
      await page.goto(url);
      const svg = page.getByRole('group', { name: 'One-line diagram' });
      await expect(svg.locator('.dg-status').first()).toBeVisible();
      /** The font the status is written in, and every status that breaks a rule, from the boxes on screen. */
      const read = () =>
        svg.evaluate((el: SVGSVGElement) => {
          const drawing = el.getBoundingClientRect();
          const plates = [...el.querySelectorAll('.dg-meter .dg-hit')];
          const texts = [...el.querySelectorAll('text.dg-t')];
          const statuses = texts.filter((t) => t.classList.contains('dg-status'));
          const meets = (a: DOMRect, b: DOMRect) =>
            Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
          /** The box of the letters themselves: an SVG text's box also has the font's empty room above and below. */
          const canvas = document.createElement('canvas').getContext('2d')!;
          const ink = (t: Element) => {
            const f = getComputedStyle(t);
            canvas.font = `${f.fontWeight} ${f.fontSize} ${f.fontFamily}`;
            const m = canvas.measureText(t.textContent!);
            const at = (t as SVGTextElement).getScreenCTM()!;
            const base = at.f + at.d * Number(t.getAttribute('y'));
            const box = t.getBoundingClientRect();
            const top = base - at.d * m.actualBoundingBoxAscent;
            const bottom = base + at.d * m.actualBoundingBoxDescent;
            return new DOMRect(box.x, top, box.width, bottom - top);
          };
          const faults: string[] = [];
          let beside = 0;
          for (const s of statuses) {
            const box = ink(s);
            const words = s.textContent!;
            const own = s.parentElement!.querySelector('.dg-hit')!.getBoundingClientRect();
            // a main meter's status (and an area meter's) stands under its plate, right of the wire that runs on,
            // with the room up to the end of its branch; any other under the middle, no wider than the plate
            if (box.top < own.bottom - 0.5) faults.push(`${words}: not under its plate`);
            if (s.getAttribute('text-anchor') === 'start') {
              beside += 1;
              if (box.left < (own.left + own.right) / 2) faults.push(`${words}: left of the wire`);
              if (box.right > drawing.right + 0.5) faults.push(`${words}: leaves the drawing`);
            } else if (box.width > own.width + 0.5) faults.push(`${words}: wider than its plate`);
            if (plates.some((p) => meets(box, p.getBoundingClientRect())))
              faults.push(`${words}: over a plate`);
            for (const other of texts)
              if (other !== s && meets(box, ink(other)))
                faults.push(`${words}: over "${other.textContent}"`);
          }
          const fonts = statuses.map((s) => {
            const f = getComputedStyle(s);
            return `${f.fontFamily} | ${f.fontWeight} | ${f.fontSize}`;
          });
          return {
            fonts: [...new Set(fonts)],
            // the size on screen: the drawing's units times its scale
            px: Math.min(
              ...statuses.map(
                (s) =>
                  parseFloat(getComputedStyle(s).fontSize) *
                  (s as SVGTextElement).getScreenCTM()!.d,
              ),
            ),
            below: statuses.length - beside,
            beside,
            faults,
          };
        });
      /** The size of plate and drawing, and the drawing on screen. */
      const drawn = () =>
        svg.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const size = el.getAttribute('data-plate');
          return `${size} ${el.getAttribute('viewBox')} ${Math.round(r.width)}x${Math.round(r.height)}`;
        });
      for (const zoom of ['Fit', '100%']) {
        await page.getByRole('button', { name: zoom }).click();
        await settled(svg);
        const onScreen = await drawn();
        for (const media of ['screen', 'print'] as const) {
          await page.emulateMedia({ media });
          await settled(svg);
          // read for each: on paper the card is wider (no top bar, no library), and the drawing is laid out for it
          await expect(svg).toHaveAttribute('data-plate', /^(l|m|s)$/);
          const size = (await svg.getAttribute('data-plate')) as 'l' | 'm' | 's';
          const font = { l: 12, m: 11, s: 10 }[size];
          const got = await read();
          // the font the status is measured in before it is written (fitStatus)
          expect(got.fonts).toEqual([`"Segoe UI", Arial, sans-serif | 600 | ${font}px`]);
          if (media === 'screen')
            expect(got.px, zoom).toBeGreaterThanOrEqual(9.99 * Math.min(1, await scaleOf(svg)));
          expect(got.below, `${zoom} ${media}`).toBeGreaterThan(0);
          expect(got.beside, `${zoom} ${media}`).toBeGreaterThan(0);
          expect(got.faults, `${zoom} ${media}`).toEqual([]);
        }
        await page.emulateMedia({ media: 'screen' });
        // back on screen the drawing is the one from before the print
        await expect.poll(drawn, { message: `${zoom} after print` }).toBe(onScreen);
      }
    });
  }

  for (const [w, h] of [
    [1920, 1080],
    [1366, 768],
    [390, 844],
  ] as const) {
    for (const [what, url, transformers] of [
      ['one transformer', PAGE, 1],
      ['two transformers', TWO, 2],
    ] as const) {
      test(`at ${w}px every plate has its three rows and nothing lies over anything, ${what}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: w, height: h });
        await page.goto(url);
        const svg = oneLine(page);
        await checkDrawing(svg, 11, `${what}, ${w}px, library open`, false);
        const opened = await settled(svg);
        const got = await read(svg);
        expect(got.kinds.symbol).toBeGreaterThanOrEqual(2 + transformers);
        expect(got.kinds.words).toBeGreaterThanOrEqual(4);
        // on opening the main meter is seen
        const main = page.locator('.dg-meter[data-device="m01"] .dg-hit');
        await expect.poll(() => inView(main)).toBe(true);
        // the supply: above its meters, or in a line at the left of the main meter (one transformer only)
        const head = await svg.evaluate((el) => {
          const s = el
            .querySelector('[data-testid^="dg-supply-"] g.dg-equipment')!
            .getBoundingClientRect();
          const m = el
            .querySelector('.dg-meter[data-device="m01"] .dg-hit')!
            .getBoundingClientRect();
          return s.bottom <= m.top ? 'above' : s.right <= m.left ? 'beside' : 'elsewhere';
        });
        expect(head).toMatch(transformers === 2 ? /^above$/ : /^(above|beside)$/);
        // on a laptop it stands beside the main meter, where one transformer allows. A phone is not checked:
        // there the plant fits neither way, and the line beside is the wider one
        if (transformers === 1 && w === 1366) expect(head).toBe('beside');
        console.log(`${what}, ${w}px: supply ${head}`);

        // the library panel changes the card; a phone has none to close
        const collapse = page.getByRole('button', { name: 'Collapse library panel' });
        const expand = page.getByRole('button', { name: 'Expand library panel' });
        if (!(await collapse.isVisible())) {
          expect(w, 'no library panel to close').toBe(390);
          return;
        }
        const scrolls = async () => {
          const c = await inCard(svg);
          return c.right + c.down;
        };
        const openScroll = await scrolls();
        await collapse.click();
        await expect(expand).toBeVisible();
        await checkDrawing(svg, 11, `${what}, ${w}px, library closed`, false);
        let closed = await settled(svg);
        // more room never gives the smaller plate
        expect(RANK.indexOf(closed.plate!)).toBeGreaterThanOrEqual(RANK.indexOf(opened.plate!));
        let before = opened;
        if (w === 1366) {
          // At 1366x768 the card is within SPARE (24 px) of a better drawing, so the one on screen is kept
          // (no jumping while a window is resized): closed, a head above would have only 16 x 11 px to spare
          // (one transformer); reopened, the kept drawing scrolls 30 px where the best one scrolls 14 (two).
          // What is kept must still be whole: on the card when closed, at most SPARE more to scroll after.
          if (transformers === 1) {
            expect(await inCard(svg)).toEqual({ out: [], right: 0, down: 0 });
          } else {
            // with the sources' pictures at the owner's size two transformers are taller than this card
            // (reported to the owner): never sideways, and no more than 71 px down
            const c = await inCard(svg);
            expect(c.right).toBe(0);
            expect(c.down).toBeLessThanOrEqual(71);
          }
          await expand.click();
          await expect(collapse).toBeVisible();
          await checkDrawing(svg, 11, `${what}, ${w}px, library reopened`, false);
          expect(await scrolls()).toBeLessThanOrEqual(openScroll + 24);
          // at 1440x900 closing and reopening the panel gives the drawing there was before
          await page.setViewportSize({ width: 1440, height: 900 });
          await page.reload();
          await expect(svg.locator('.dg-meter[data-device]')).toHaveCount(11);
          const first = await settled(svg);
          await collapse.click();
          await expect(expand).toBeVisible();
          await settled(svg);
          await expand.click();
          await expect.poll(async () => (await layoutOf(svg)).meters).toEqual(first.meters);
          expect((await settled(svg)).plate).toBe(first.plate);
          // what one window gives however one came to it, after a reload too, is asked outside that band:
          // near the limit (within 24 px) the drawing on screen is deliberately kept, as at 1440x900 closed
          await page.setViewportSize({ width: 1536, height: 864 });
          await page.reload();
          await expect(svg.locator('.dg-meter[data-device]')).toHaveCount(11);
          before = await settled(svg);
          await collapse.click();
          await expect(expand).toBeVisible();
          closed = await settled(svg);
        }
        // the same window and panel give the same drawing, however one came to it
        await page.reload();
        await expect(svg.locator('.dg-meter[data-device]')).toHaveCount(11);
        expect((await settled(svg)).meters).toEqual(closed.meters);
        await expand.click();
        await expect.poll(async () => (await layoutOf(svg)).meters).toEqual(before.meters);
        expect((await settled(svg)).plate).toBe(before.plate);
      });

      test(`at ${w}px Tab goes from the main meter area by area, ${what}`, async ({ page }) => {
        await page.setViewportSize({ width: w, height: h });
        await page.goto(url);
        const svg = oneLine(page);
        await expect(svg.locator('.dg-meter[data-device]')).toHaveCount(11);
        await settled(svg);
        await checkTabOrder(page, svg, 11);
      });
    }
  }

  for (const [w, h] of [
    [1920, 1080],
    [1366, 768],
  ] as const) {
    test(`at ${w}px a zoom chosen by hand keeps size and arrangement`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(PAGE);
      const svg = oneLine(page);
      await expect(svg).toBeVisible();
      await settled(svg);
      await page.getByRole('button', { name: 'Zoom in' }).click();
      const chosen = await settled(svg);
      await page.getByRole('button', { name: 'Collapse library panel' }).click();
      await expect(page.getByRole('button', { name: 'Expand library panel' })).toBeVisible();
      expect(await settled(svg)).toEqual(chosen);
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await settled(svg)).toEqual(chosen);
    });
  }

  /**
   * Whether the plate stands inside what the card shows of the diagram. A plate that is wider than the card
   * (a phone, zoomed in) cannot: it has to show its start and fill the card.
   */
  const inView = (hit: Locator) =>
    hit.evaluate((el) => {
      const a = el.closest('.dg-area')!;
      const view = a.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const along = (lo: number, hi: number, size: number) =>
        hi - lo > size ? Math.abs(lo) <= 1 : lo >= -0.5 && hi <= size + 0.5;
      return (
        along(r.left - view.left, r.right - view.left, a.clientWidth) &&
        along(r.top - view.top, r.bottom - view.top, a.clientHeight)
      );
    });

  for (const [w, h] of [
    [1366, 768],
    [390, 844],
  ] as const) {
    test(`at ${w}px "100%" keeps the main meter in view`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(PAGE);
      const main = page.locator('.dg-meter[data-device="m01"] .dg-hit');
      await expect(main).toBeVisible();
      await expect.poll(() => inView(main)).toBe(true);
      for (const name of ['100%', 'Zoom in', 'Zoom in']) {
        await page.getByRole('button', { name }).click();
        await page.getByRole('button', { name: '100%' }).click();
        await expect.poll(() => inView(main), name).toBe(true);
      }
    });

    test(`at ${w}px a zoom by keys keeps the focused plate in view`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(PAGE);
      // the alarms come after the drawing and make the navigator taller, the card under it shorter: first that
      await expect(page.locator('.dg-nav-who')).toBeVisible();
      // the last plate of the drawing: far to the right of the middle
      const hit = page.locator('.dg-meter[data-device] .dg-hit').last();
      await hit.focus();
      await expect.poll(() => inView(hit)).toBe(true);
      for (const key of ['+', '+', '+', '+', '-', '-', '0']) {
        await page.keyboard.press(key);
        expect(await inView(hit), key).toBe(true);
      }
    });
  }

  test('a zoom keeps the middle of the card, and the top at the top', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const svg = page.getByRole('group', { name: 'One-line diagram' });
    await settled(svg);
    await page.getByRole('button', { name: '100%' }).click();
    // 150 %: the drawing is wider than the card, so that there is a middle to keep
    for (let i = 0; i < 2; i += 1) await page.getByRole('button', { name: 'Zoom in' }).click();
    const area = page.getByRole('region', { name: /plus and minus keys zoom/ });
    await area.evaluate((el) => (el.scrollLeft = 150));
    expect(await area.evaluate((el) => el.scrollLeft)).toBe(150);
    /** The point of the drawing, in its own units, under the middle of the card's upper edge. */
    const middle = () =>
      area.evaluate((a) => {
        const el = a.querySelector<SVGSVGElement>('.dg-svg > svg')!;
        const d = el.getBoundingClientRect();
        const scale = d.width / el.viewBox.baseVal.width;
        const x = a.getBoundingClientRect().left + a.clientWidth / 2;
        return { u: (x - d.left) / scale, top: a.scrollTop };
      });
    const before = await middle();
    for (const name of ['Zoom in', 'Zoom in', 'Zoom out']) {
      await page.getByRole('button', { name }).click();
      const now = await middle();
      expect(Math.abs(now.u - before.u), name).toBeLessThan(3);
      expect(now.top, name).toBe(0);
    }
  });

  test('a plate with the red ring of the voltage navigator shows the keyboard focus too', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const lit = page.locator('.dg-meter.hl');
    await expect(lit).toHaveCount(1);
    const style = (meter: Locator, part: string) =>
      meter.locator(part).evaluate((el) => {
        const f = getComputedStyle(el);
        return { stroke: f.stroke, width: f.strokeWidth, pulse: f.animationName };
      });
    const red = await style(lit, '.dg-ring');
    expect(red).toMatchObject({ width: '3px', pulse: 'dgpulse' });
    const other = page.locator('.dg-meter[data-device]:not(.hl)').first();
    await other.locator('.dg-hit').focus();
    const focus = await style(other, '.dg-ring');
    expect(focus.stroke).not.toBe(red.stroke);
    await lit.locator('.dg-hit').focus();
    // the ring is the focus ring of every plate, and the red one is still there, at the plate's edge
    expect(await style(lit, '.dg-ring')).toEqual(focus);
    expect(await style(lit, '.dg-hit')).toEqual(red);
    await lit.locator('.dg-hit').blur();
    expect(await style(lit, '.dg-ring')).toEqual(red);
  });

  for (const width of [1366, 390]) {
    test(`at ${width}px the diagram scrolls inside its card, never the page`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(PAGE);
      await expect(page.getByRole('group', { name: 'One-line diagram' })).toBeVisible();
      // to the largest step
      const zoomIn = page.getByRole('button', { name: 'Zoom in' });
      for (let i = 0; i < 6 && (await zoomIn.isEnabled()); i += 1) await zoomIn.click();
      await expect(zoomIn).toBeDisabled();
      const over = await page.evaluate(() => {
        const area = document.querySelector('.dg-area')!;
        return {
          page: document.documentElement.scrollWidth - window.innerWidth,
          card: area.scrollWidth - area.clientWidth,
        };
      });
      expect(over.page).toBeLessThanOrEqual(0);
      expect(over.card).toBeGreaterThan(0);
    });
  }

  for (const [w, h] of [
    [1366, 768],
    [390, 844],
  ] as const) {
    test(`has no axe violations at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(PAGE);
      await expect(page.getByRole('group', { name: 'One-line diagram' })).toBeVisible();
      const res = await new AxeBuilder({ page })
        .include('.dg-ref')
        .disableRules(['color-contrast'])
        .analyze();
      expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
      // contrast is checked on the whole card too (SVG text included)
      const contrast = await new AxeBuilder({ page })
        .include('.dg-ref')
        .withRules(['color-contrast'])
        .analyze();
      expect(contrast.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
    });
  }
});

// Generated plants. The mock answers inside the page (page.route cannot reach it), so the spec wraps fetch and
// gives its own tree and meters for GET /hierarchy and GET /overview.
const NAMES = [
  'Ring Frame 1',
  'Ring Frame 2',
  'Carding',
  'Draw Frame',
  'Winder',
  'Humidifier',
  'Lighting',
  'Blow Room',
  'Compressor',
  'Chiller',
  'Boiler Fan',
  'Water Pump',
];

interface Plant {
  /** A main meter under the transformer. */
  main: boolean;
  /** [name, meters in it, meters of an area inside it, has its own meter] */
  areas: readonly (readonly [string, number, number?, boolean?])[];
}

function plantNodes(plant: Plant) {
  const nodes: (TreeNode & Record<string, unknown>)[] = [];
  let meters = 0;
  // a breaker name on whatever a breaker of the drawing feeds, as Setup stores it: not on a main meter
  let q = 0;
  const add = (
    id: string,
    parentId: string | null,
    kind: string,
    name: string,
    extra: { isTotal?: boolean } & Record<string, unknown> = {},
  ) => {
    const parent = nodes.find((n) => n.id === parentId);
    nodes.push({
      id,
      parentId,
      kind,
      name,
      deviceId: null,
      isTotal: false,
      sortOrder: nodes.filter((n) => n.parentId === parentId).length,
      path: `${parent ? parent.path : '/'}${id}/`,
      depth: parent ? (parent.depth as number) + 1 : 0,
      ...(['transformer', 'area', 'meter'].includes(kind) && !extra.isTotal
        ? { breakerName: `Q${(q += 1)}` }
        : {}),
      ...extra,
    });
  };
  const meter = (parentId: string, name: string, isTotal = false) => {
    meters += 1;
    add(`n${meters}`, parentId, 'meter', name, { deviceId: `g${meters}`, isTotal });
  };
  add('site1', null, 'site', 'Practice plant');
  add('grid', 'site1', 'supply', 'Utility Supply', { ratingKv: 11 });
  add('tx1', 'grid', 'transformer', 'Transformer 1', { ratingKv: 0.4, ratingKva: 1600 });
  if (plant.main) meter('tx1', 'Main Incomer', true);
  let k = 0;
  plant.areas.forEach(([name, count, inner = 0, own = false], a) => {
    add(`a${a}`, 'tx1', 'area', name);
    if (own) meter(`a${a}`, `${name} total`, true);
    for (let i = 0; i < count; i += 1) meter(`a${a}`, NAMES[k++ % NAMES.length]!);
    if (inner) {
      add(`a${a}-in`, `a${a}`, 'area', 'Compressed Air');
      for (let i = 0; i < inner; i += 1) meter(`a${a}-in`, `Compressor ${i + 1}`);
    }
  });
  return { nodes, meters };
}

/** Meter 3 (where there is one) has never answered, so that a status stands in words among the plates. */
async function servePlant(page: Page, plant: Plant) {
  const { nodes, meters } = plantNodes(plant);
  await page.addInitScript(
    ({ nodes, meters }) => {
      const native = window.fetch.bind(window);
      let mock: typeof fetch = native;
      const wrapped: typeof fetch = async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
          location.origin,
        );
        if (!url.pathname.startsWith('/api/v1/')) return native(input, init);
        const res = await mock(input, init);
        const path = url.pathname.slice('/api/v1'.length);
        if (path !== '/hierarchy' && path !== '/overview') return res;
        const body = await res.json();
        if (path === '/hierarchy') Object.assign(body, { nodes, unassigned: [], retired: [] });
        else {
          const like = body.devices.find((d: { online: boolean }) => d.online);
          body.devices = Array.from({ length: meters }, (_, i) => ({
            ...like,
            id: `g${i + 1}`,
            name: `Meter ${i + 1}`,
            ...(i === 2 ? { online: false, last_seen: null } : {}),
          }));
        }
        return new Response(JSON.stringify(body), {
          status: res.status,
          headers: { 'Content-Type': 'application/json' },
        });
      };
      Object.defineProperty(window, 'fetch', {
        configurable: true,
        get: () => wrapped,
        set: (v: typeof fetch) => {
          mock = v;
        },
      });
    },
    { nodes, meters },
  );
  return meters;
}

const PLANTS: Record<string, Plant> = {
  '20 meters': {
    main: true,
    areas: [
      ['Spinning', 6],
      ['Weaving', 5],
      ['Utilities', 2, 2],
      ['Finishing', 4],
    ],
  },
  '30 meters': {
    main: true,
    areas: [
      ['Spinning', 9],
      ['Weaving', 7],
      ['Utilities', 3, 2],
      ['Finishing', 5],
      ['Warehouse', 3],
    ],
  },
  'one area with 30 meters': { main: true, areas: [['Spinning', 30]] },
  'no main meter': {
    main: false,
    areas: [
      ['Spinning', 4],
      ['Weaving', 3],
    ],
  },
  'an area with its own meter': {
    main: true,
    areas: [
      ['Spinning', 4, 0, true],
      ['Weaving', 3],
    ],
  },
  'one meter': { main: true, areas: [] },
};

test.describe('v2 one-line diagram, generated plants', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  for (const [what, plant] of Object.entries(PLANTS)) {
    for (const [w, h] of [
      [1920, 1080],
      [1366, 768],
      [390, 844],
    ] as const) {
      test(`${what} at ${w}px: rows, sizes, nothing over anything, Tab order`, async ({ page }) => {
        await page.setViewportSize({ width: w, height: h });
        const meters = await servePlant(page, plant);
        await page.goto(PAGE);
        const svg = oneLine(page);
        await checkDrawing(svg, meters, `${what}, ${w}px`);
        // the 20 and the 30 meters of the owner's request: all on one desktop screen, no scrolling
        if (w === 1920 && (what === '20 meters' || what === '30 meters'))
          expect(await inCard(svg)).toEqual({ out: [], right: 0, down: 0 });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        ).toBeLessThanOrEqual(0);
        await checkTabOrder(page, svg, meters);
      });
    }
  }
});

test.describe('v2 one-line diagram, while it runs', () => {
  // no frozen clock and no fixture: the simulated plant sends live values and raises alarms
  for (const [w, h] of [
    [1920, 1080],
    [1366, 768],
  ] as const) {
    test(`at ${w}px values, a new alarm and a scroll bar change neither size nor arrangement`, async ({
      playwright,
      baseURL,
    }) => {
      test.setTimeout(90_000);
      // a browser of its own: the headless one hides every scroll bar unless told not to
      const browser = await playwright.chromium.launch({
        ignoreDefaultArgs: ['--hide-scrollbars'],
      });
      const page = await browser.newPage({
        baseURL,
        viewport: { width: w, height: h },
        locale: 'en-GB',
        timezoneId: 'Asia/Karachi',
      });
      await page.goto('/diagrams/one-line?ui=v2');
      const svg = oneLine(page);
      await expect(svg.locator('.dg-meter[data-device="mtr-10"]')).toBeVisible();
      const before = await settled(svg);
      const kw = () => svg.locator('.dg-meter [data-testid^="dg-kw-"]').allTextContents();
      const first = await kw();
      await expect
        .poll(async () => (await kw()).join(), { timeout: 20_000 })
        .not.toBe(first.join());
      expect(await settled(svg), 'after live values').toEqual(before);

      const badges = svg.locator('[data-part="badge"]');
      const had = await badges.count();
      await page.evaluate(() =>
        (
          window as unknown as { __qtecMock: { setFault: (id: string, f: string) => void } }
        ).__qtecMock.setFault('mtr-10', 'undervoltage'),
      );
      await expect.poll(() => badges.count(), { timeout: 30_000 }).toBeGreaterThan(had);
      expect(await settled(svg), 'after a new alarm').toEqual(before);

      const area = page.locator('.dg-area');
      const width = () => area.evaluate((a) => a.clientWidth);
      const wide = await width();
      await page.addStyleTag({ content: '.dg-area { overflow: scroll !important }' });
      // the bars really take room from the card
      expect(await width()).toBeLessThan(wide);
      await page.waitForTimeout(1500);
      // the drawing in its own units. The width on screen is left out: these bars are forced onto a plant that
      // fits, and "Fit" then scales it into what is left; a plant that scrolls by itself stays at 100 %
      expect({ ...(await settled(svg)), drawn: null }, 'with scroll bars').toEqual({
        ...before,
        drawn: null,
      });
      await browser.close();
    });
  }
});

/** The figures of one meter's plate against the overview answer of this moment. */
async function liveKw(page: Page, svg: Locator) {
  const said = await svg.locator('.dg-meter [data-testid^="dg-kw-"]').evaluateAll((els) =>
    els.map((e) => ({
      id: e.getAttribute('data-testid')!.slice('dg-kw-'.length),
      text: e.textContent!,
    })),
  );
  const devices: { id: string; values: Record<string, { value: number }> }[] = await page.evaluate(
    async () => (await (await fetch('/api/v1/overview?siteId=site1')).json()).devices,
  );
  return said.map(({ id, text }) => {
    const live = devices.find((d) => d.id === id)?.values['p_total']?.value;
    const shown = Number(/^([\d,]+(?:\.\d{1,2})?) kW$/.exec(text)?.[1]?.replaceAll(',', ''));
    // a practice plant holds its figures within 0.5 %, and 0 stays 0
    const ok = live !== undefined && Math.abs(shown - live) <= 0.01 * live + 0.005;
    return ok ? '' : `${id}: plate "${text}", live ${live}`;
  });
}

test.describe('v2 one-line diagram, practice plants', () => {
  // by address, with the simulated plant's own clock: no fixture
  for (const [plant, meters] of [
    ['image', 7],
    ['20', 20],
    ['30', 30],
  ] as const) {
    for (const [w, h] of [
      [1920, 1080],
      [1366, 768],
    ] as const) {
      test(`plant=${plant} at ${w}px: nothing over anything, no console error`, async ({
        page,
      }) => {
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('console', (m) => {
          if (m.type() === 'error') errors.push(m.text());
        });
        await page.setViewportSize({ width: w, height: h });
        await page.goto(`/diagrams/one-line?ui=v2&plant=${plant}`);
        const svg = oneLine(page);
        await checkDrawing(svg, meters, `plant=${plant}, ${w}px`);
        // one screen at 1920, without scrolling
        if (w === 1920) expect(await inCard(svg)).toEqual({ out: [], right: 0, down: 0 });
        await expect(svg.locator('[data-testid^="dg-bus-"]')).toHaveCount(1);
        expect(
          await svg
            .locator('g.dg-equipment')
            .evaluateAll((els) => els.map((e) => e.getAttribute('data-kind')).sort()),
        ).toEqual(['generator', 'solar', 'utility']);
        // the one breaker of the strip below, outside the drawing
        await expect(page.locator('.dg-foot g.dg-breaker')).toHaveCount(1);
        expect(
          await page
            .locator('.dg-foot > span')
            .evaluateAll((els) =>
              els.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent),
            ),
        ).toEqual([]);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        ).toBeLessThanOrEqual(0);
        // the three main meters first, then the loads
        const got = await checkTabOrder(page, svg, meters);
        const mains = await page.evaluate(async () => {
          const tree = await (await fetch('/api/v1/hierarchy?siteId=site1')).json();
          return (tree.nodes as TreeNode[])
            .filter((n) => n.isTotal && n.deviceId)
            .map((n) => n.deviceId!);
        });
        expect(got.slice(0, 3).sort()).toEqual(mains.sort());
        if (plant === 'image') {
          await expect(svg).toHaveAttribute('data-plate', w === 1920 ? 'l' : 'm');
          await expect
            .poll(async () => (await liveKw(page, svg)).filter(Boolean), { timeout: 20_000 })
            .toEqual([]);
          expect(await liveKw(page, svg)).toHaveLength(meters);
          // energy of the shift on every plate, the generator's 0 included
          await expect
            .poll(
              () =>
                svg
                  .locator('.dg-meter .fp > title')
                  .evaluateAll((els) =>
                    els
                      .map((e) => e.textContent!)
                      .filter((t) => !/this shift [\d,]+(\.\d+)? kWh/.test(t)),
                  ),
              { timeout: 20_000 },
            )
            .toEqual([]);
        }
        expect(errors).toEqual([]);
      });
    }
  }
});

/** The plants of the simulated site, by address; `default` is the one without a practice plant. */
const addressOf = (plant: string) =>
  `/diagrams/one-line?ui=v2${plant === 'default' ? '' : `&plant=${plant}`}`;

/** The drawn ink of every plate and every source's picture, in px on screen, and every word that is cut. */
const inkSizes = (svg: Locator) =>
  svg.evaluate((el) => {
    const size = (e: Element) => {
      const r = e.getBoundingClientRect();
      return { width: r.width, height: r.height };
    };
    return {
      plates: [...el.querySelectorAll('.dg-meter[data-device] .dg-hit')].map(size),
      pictures: [...el.querySelectorAll('g.dg-equipment')].map((e) => ({
        kind: e.getAttribute('data-kind')!,
        ...size(e),
      })),
      cut: [...el.querySelectorAll('text')]
        .map((t) => {
          const c = t.cloneNode(true) as Element;
          c.querySelectorAll('title').forEach((x) => x.remove());
          return c.textContent ?? '';
        })
        .filter((t) => t.includes('…')),
    };
  });

/** The owner's rule: a meter's plate is visibly smaller than the sources' pictures. */
test.describe('v2 one-line diagram, plates smaller than the pictures', () => {
  for (const [plant, meters] of [
    ['default', 0],
    ['image', 7],
    ['20', 20],
    ['30', 30],
  ] as const) {
    for (const [w, h] of [
      [1920, 1080],
      [1440, 900],
      [1366, 768],
    ] as const) {
      test(`plant=${plant} at ${w}px: on opening and after "Fit"`, async ({ page }) => {
        await page.setViewportSize({ width: w, height: h });
        await page.goto(addressOf(plant));
        const svg = oneLine(page);
        const all = svg.locator('.dg-meter[data-device]');
        if (meters) await expect(all).toHaveCount(meters);
        else await expect(all.first()).toBeVisible();
        await page.evaluate(() => document.fonts.ready);

        const check = async (when: string) => {
          await settled(svg);
          const got = await inkSizes(svg);
          expect(got.plates.length, when).toBeGreaterThan(0);
          const one = new Set(
            got.plates.map((p) => `${p.width.toFixed(1)}x${p.height.toFixed(1)}`),
          );
          expect([...one], when).toHaveLength(1);
          const plate = got.plates[0]!;
          expect(plate.width, when).toBeLessThanOrEqual(154);
          const kinds = got.pictures.map((p) => p.kind);
          expect(kinds, when).toContain('utility');
          if (meters) expect(kinds.sort(), when).toEqual(['generator', 'solar', 'utility']);
          for (const p of got.pictures) {
            const what = `${when}: plate against ${p.kind}`;
            if (p.kind === 'utility') {
              expect(plate.width, what).toBeLessThanOrEqual(p.width);
              expect(plate.height, what).toBeLessThan(p.height);
            } else {
              expect(plate.width, what).toBeLessThanOrEqual(0.8 * p.width);
              expect(plate.height, what).toBeLessThanOrEqual(0.7 * p.height);
            }
          }
          const { letter } = await read(svg);
          const small = Math.min(1, await scaleOf(svg));
          expect(letter.px, `${when}: "${letter.of}"`).toBeGreaterThanOrEqual(8.99 * small);
          // the practice plants' names are written whole
          if (meters) expect(got.cut, when).toEqual([]);
          // a practice plant is one screen at 1920
          if (meters && w === 1920)
            expect(await inCard(svg), when).toEqual({ out: [], right: 0, down: 0 });
        };

        await check('on opening');
        await page.getByRole('button', { name: 'Zoom in' }).click();
        await page.getByRole('button', { name: 'Fit' }).click();
        await check('after "Fit"');
      });
    }
  }
});

/**
 * A time at which the default plant shows "Energy held for review": the practice data holds a jump of the main
 * meter 90 minutes before the page was loaded, and the note counts it once the running shift (from 06:00, 14:00
 * or 22:00 site time) is older than that. The note makes the card taller, which is what let the drawing set it.
 */
const NOTE_AT = new Date('2026-12-15T07:45:00+05:00');

/** The browser's clock starts at `NOTE_AT` and runs on; call before `page.goto`. */
const atNoteTime = (page: Page) => page.clock.install({ time: NOTE_AT });

/**
 * With real scroll bars a drawing that sets its card's size can start an endless redraw: the card grows, a bar
 * comes, the drawing is laid out again, the bar goes. The page then fails with React's "maximum update depth".
 */
test.describe('v2 one-line diagram, with visible scroll bars', () => {
  const SIZES = [
    [1920, 1080],
    [1680, 1050],
    [1600, 900],
    [1536, 864],
    [1440, 900],
    [1366, 768],
    [1366, 650],
  ] as const;

  /** A browser of its own: the headless one hides every scroll bar unless told not to. */
  const WITH_BARS = { ignoreDefaultArgs: ['--hide-scrollbars'] };

  async function open(browser: Browser, baseURL: string, plant: string, w: number, h: number) {
    const page = await browser.newPage({
      baseURL,
      viewport: { width: w, height: h },
      locale: 'en-GB',
      timezoneId: 'Asia/Karachi',
    });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    if (plant === 'default') await atNoteTime(page);
    await page.goto(addressOf(plant));
    // a page that has already failed shows no meter: its error is what is reported
    await expect(
      page.locator('.dg-meter[data-device]').first().or(page.getByText('could not be loaded')),
    ).toBeVisible();
    // the default plant is measured only with its note on the card (a failed page is reported by its error)
    if (plant === 'default')
      await expect(
        page.getByTestId('held-note').or(page.getByText('could not be loaded')),
      ).toBeVisible();
    return { page, errors };
  }

  /** The page stands, nothing around the diagram's card scrolls, and the drawing has come to rest. */
  async function still(page: Page, errors: string[], when: string, pageScrolls = false) {
    const drawing = () =>
      page.evaluate(() => {
        const el = document.querySelector('.dg-svg > svg');
        return el && `${el.getAttribute('viewBox')} at ${el.getAttribute('width')}`;
      });
    await page.waitForTimeout(800);
    const first = await drawing();
    await page.waitForTimeout(500);
    expect(errors, when).toEqual([]);
    await expect(page.getByText('could not be loaded'), when).toHaveCount(0);
    expect(first, when).not.toBeNull();
    expect(await drawing(), when).toBe(first);
    // the boxes around the card, up to the page itself: a bar on one of them changes the card's size
    const bars = await page.evaluate(() => {
      const out: string[] = [];
      for (let e = document.querySelector('.dg-area')!.parentElement; e; e = e.parentElement) {
        const root = e === document.documentElement;
        const style = getComputedStyle(e);
        const scrolls = (flow: string) => /auto|scroll/.test(flow) || (root && flow === 'visible');
        if (
          (scrolls(style.overflowY) && e.scrollHeight > e.clientHeight) ||
          (scrolls(style.overflowX) && e.scrollWidth > e.clientWidth)
        )
          out.push(`${e.tagName.toLowerCase()}.${e.className}`);
      }
      return out;
    });
    if (!pageScrolls) expect(bars, when).toEqual([]);
  }

  test('a voltage alarm leaves all 30 meters on a 1920 screen, the box clear of everything', async ({
    playwright,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const browser = await playwright.chromium.launch(WITH_BARS);
    const { page, errors } = await open(browser, baseURL!, '30', 1920, 1080);
    await still(page, errors, 'opened');
    await page.evaluate(() =>
      (
        window as unknown as { __qtecMock: { setFault: (id: string, f: string) => void } }
      ).__qtecMock.setFault('mtr-21', 'undervoltage'),
    );
    await expect(page.getByTestId('dg-nav')).toContainText('(Most Recent)', { timeout: 30_000 });
    await still(page, errors, 'with the alarm');
    const read = () =>
      page.evaluate(() => {
        const area = document.querySelector<HTMLElement>('.dg-area')!;
        const view = area.getBoundingClientRect();
        const nav = document.querySelector('.dg-nav')!.getBoundingClientRect();
        const plates = [...area.querySelectorAll('.dg-meter[data-device] .dg-hit')];
        const under = [
          ...document.querySelectorAll(
            '.dg-ref .g-title, .dg-zoom button, .dg-svg .dg-t, .dg-svg .dg-eq, .dg-svg .dg-hit',
          ),
        ].filter((e) => {
          const r = e.getBoundingClientRect();
          return (
            r.left < nav.right &&
            r.right > nav.left &&
            r.top < nav.bottom &&
            r.bottom > nav.top &&
            // what is scrolled out of the drawing is not covered
            (!area.contains(e) || (r.top < view.bottom && r.bottom > view.top))
          );
        });
        return {
          plates: plates.length,
          outside: plates.filter((e) => {
            const r = e.getBoundingClientRect();
            return r.top < view.top || r.bottom > view.top + area.clientHeight;
          }).length,
          scroll: area.scrollHeight - area.clientHeight,
          under: under.map((e) => e.textContent || e.getAttribute('class')),
          flow: document.querySelector('.dg-nav')!.classList.contains('flow'),
          line: document.querySelector('.dg-nav')!.classList.contains('line'),
          below: nav.top - document.querySelector('.dg-zoom')!.getBoundingClientRect().top,
        };
      });
    const wide = await read();
    expect(wide).toMatchObject({ plates: 30, outside: 0, scroll: 0, under: [] });
    // where the drawing is shrunk, the box is one line in the row of the zoom buttons
    await page.setViewportSize({ width: 1366, height: 768 });
    await still(page, errors, 'at 1366');
    const narrow = await read();
    expect(narrow).toMatchObject({ flow: false, line: true, under: [] });
    expect(narrow.below).toBeLessThanOrEqual(4);
    // and a low window: the card grows with the page, so that its own lines are not cut off
    await page.setViewportSize({ width: 844, height: 390 });
    await still(page, errors, 'at 844x390', true);
    expect(
      await page.evaluate(() => {
        const card = document.querySelector('.dg-ref > .gadget')!;
        return card.scrollHeight - card.clientHeight;
      }),
    ).toBeLessThanOrEqual(0);
    await browser.close();
  });

  test('the drawing chosen with the alarm box on its own row is no taller than the room left', async ({
    playwright,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const browser = await playwright.chromium.launch(WITH_BARS);
    const { page, errors } = await open(browser, baseURL!, 'image', 1366, 768);
    await still(page, errors, 'opened');
    await page.evaluate(() =>
      (
        window as unknown as { __qtecMock: { setFault: (id: string, f: string) => void } }
      ).__qtecMock.setFault('mtr-21', 'undervoltage'),
    );
    await expect(page.getByTestId('dg-nav')).toContainText('(Most Recent)', { timeout: 30_000 });
    // a narrow window gives the box a row of its own, which it keeps when the window is wide again
    await page.setViewportSize({ width: 700, height: 768 });
    await still(page, errors, 'narrow');
    await page.setViewportSize({ width: 1366, height: 768 });
    const check = async (when: string) => {
      await still(page, errors, when);
      await expect(page.locator('.dg-nav.flow'), when).toHaveCount(1);
      // the rule: the drawing takes no more height than the card has free for it, so nothing to scroll down to
      const down = await page.locator('.dg-area').evaluate((a) => a.scrollHeight - a.clientHeight);
      expect(down, when).toBeLessThanOrEqual(0);
    };
    await check('wide again');
    await page.getByRole('button', { name: 'Collapse library panel' }).click();
    await check('library closed');
    await page.getByRole('button', { name: 'Expand library panel' }).click();
    await check('library opened');
    await browser.close();
  });

  test('the alarm box does not cover the vertical scroll bar of the drawing', async ({
    playwright,
    baseURL,
  }) => {
    const browser = await playwright.chromium.launch(WITH_BARS);
    // a window that holds the plant at 100 %, so that the box lies over the card; one step larger brings the bar
    const { page, errors } = await open(browser, baseURL!, '30', 1920, 1080);
    await still(page, errors, 'opened');
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await still(page, errors, 'zoomed in');
    const got = await page.evaluate(() => {
      const area = document.querySelector<HTMLElement>('.dg-area')!;
      const nav = document.querySelector('.dg-nav')!.getBoundingClientRect();
      const box = area.getBoundingClientRect();
      return {
        bar: area.offsetWidth - area.clientWidth,
        barLeft: box.left + area.clientWidth,
        navRight: nav.right,
        flow: document.querySelector('.dg-nav')!.classList.contains('flow'),
      };
    });
    // there is a vertical bar, and the box lies over the card
    expect(got.bar).toBeGreaterThan(0);
    expect(got.flow).toBe(false);
    expect(got.navRight).toBeLessThanOrEqual(got.barLeft);
    await browser.close();
  });

  for (const plant of ['default', 'image', '20', '30']) {
    test(`plant=${plant}: every window size opens and rests`, async ({ playwright, baseURL }) => {
      const browser = await playwright.chromium.launch(WITH_BARS);
      for (const [w, h] of SIZES) {
        const { page, errors } = await open(browser, baseURL!, plant, w, h);
        await still(page, errors, `${w}x${h}`);
        await page.close();
      }
      await browser.close();
    });
  }

  // a print preview resizes the card too
  for (const plant of ['default', '30']) {
    test(`plant=${plant}: printing and coming back leaves the same drawing`, async ({
      playwright,
      baseURL,
    }) => {
      const browser = await playwright.chromium.launch(WITH_BARS);
      const { page, errors } = await open(browser, baseURL!, plant, 1366, 768);
      await still(page, errors, 'before');
      const drawing = () =>
        page.locator('.dg-svg > svg').evaluate((el) => {
          const r = el.getBoundingClientRect();
          return `${el.getAttribute('viewBox')} ${Math.round(r.width)}x${Math.round(r.height)}`;
        });
      const before = await drawing();
      await page.emulateMedia({ media: 'print' });
      await page.waitForTimeout(800);
      expect(errors, 'in print').toEqual([]);
      await page.emulateMedia({ media: 'screen' });
      await still(page, errors, 'back on screen');
      await expect.poll(drawing).toBe(before);
      await browser.close();
    });
  }

  // a phone turned on its side: the page scrolls, the drawing is not squeezed to a strip
  for (const plant of ['default', 'image']) {
    test(`plant=${plant}: in a low window the diagram keeps a usable height`, async ({
      playwright,
      baseURL,
    }) => {
      const browser = await playwright.chromium.launch(WITH_BARS);
      const { page, errors } = await open(browser, baseURL!, plant, 390, 844);
      await still(page, errors, 'upright');
      await page.setViewportSize({ width: 844, height: 390 });
      const area = page.locator('.dg-area');
      const height = () => area.evaluate((el) => el.getBoundingClientRect().height);
      await expect.poll(height).toBeGreaterThanOrEqual(260);
      // the page scrolls to the foot of the card
      const foot = page.locator('.dg-foot');
      await foot.scrollIntoViewIfNeeded();
      await expect(foot).toBeInViewport();
      await page.waitForTimeout(800);
      const first = await height();
      await page.waitForTimeout(500);
      expect(await height()).toBe(first);
      expect(errors).toEqual([]);
      // nothing of this from 650 px of height on
      await page.setViewportSize({ width: 1366, height: 650 });
      await expect(area).toHaveCSS('min-height', '0px');
      await browser.close();
    });
  }

  test('a window made slowly smaller and larger again never starts a redraw loop', async ({
    playwright,
    baseURL,
  }) => {
    const browser = await playwright.chromium.launch(WITH_BARS);
    const { page, errors } = await open(browser, baseURL!, 'default', 1920, 1080);
    // the bars of this browser really take room
    expect(
      await page.evaluate(() => {
        const e = document.body.appendChild(document.createElement('div'));
        e.style.cssText = 'width:100px;height:100px;overflow:scroll';
        const bar = e.offsetWidth - e.clientWidth;
        e.remove();
        return bar;
      }),
    ).toBeGreaterThan(0);
    const STEPS = 20;
    const down = Array.from({ length: STEPS + 1 }, (_, i) => i / STEPS);
    for (const t of [...down, ...down.slice(0, -1).reverse()]) {
      await page.setViewportSize({
        width: Math.round(1920 - (1920 - 1366) * t),
        height: Math.round(1080 - (1080 - 650) * t),
      });
      await page.waitForTimeout(120);
      expect(errors, `step ${t}`).toEqual([]);
    }
    await still(page, errors, 'back at 1920x1080');
    await browser.close();
  });
});

/**
 * Printed from a normal window: the whole diagram on one page. page.pdf keeps the drawing that was chosen on
 * screen (no resize observer runs) and lays it out at the paper's size at 96 px to the inch, so the test holds
 * the card's resize observer, takes the print styles and the A4 size, and reads the positions. Then two real
 * PDFs: the page's own size (landscape) and the size chosen in the dialog.
 */
test.describe('v2 one-line diagram, printed on A4', () => {
  const PAGES = { portrait: [794, 1123], landscape: [1123, 794] } as const;
  const METERS = { default: 3, image: 7, '20': 20, '30': 30 } as const;
  /** The sheets of a PDF: how many, and whether the first is wider than high. */
  const sheets = (pdf: Buffer) => {
    const text = pdf.toString('latin1');
    const box = /\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)/.exec(text)!;
    return {
      pages: text.match(/\/Type\s*\/Page\b/g)!.length,
      wide: Number(box[1]) > Number(box[2]),
    };
  };

  for (const [w, h] of [
    [1920, 1080],
    [1366, 768],
  ] as const)
    for (const way of ['portrait', 'landscape'] as const)
      for (const [plant, meters] of Object.entries(METERS)) {
        test(`plant=${plant}, ${way}, from ${w}px: all of it on one page`, async ({ page }) => {
          await page.addInitScript(() => {
            const Real = window.ResizeObserver;
            window.ResizeObserver = class extends Real {
              constructor(seen: ResizeObserverCallback) {
                super((...args) => {
                  if (!document.body.dataset.printing) seen(...args);
                });
              }
            };
          });
          await page.setViewportSize({ width: w, height: h });
          if (plant === 'default') await atNoteTime(page);
          await page.goto(addressOf(plant));
          if (plant === 'default') await expect(page.getByTestId('held-note')).toBeVisible();
          await settled(oneLine(page));
          await page.evaluate(() => (document.body.dataset.printing = 'yes'));
          await page.emulateMedia({ media: 'print' });
          const [width, height] = PAGES[way];
          await page.setViewportSize({ width, height });
          const read = () =>
            page.evaluate(() => {
              /** The part of the page an element can be seen in: the window, cut by every box that clips. */
              const seenIn = (el: Element) => {
                const v = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
                for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
                  if (e instanceof SVGElement || getComputedStyle(e).overflow === 'visible')
                    continue;
                  const r = e.getBoundingClientRect();
                  v.left = Math.max(v.left, r.left);
                  v.top = Math.max(v.top, r.top);
                  v.right = Math.min(v.right, r.right);
                  v.bottom = Math.min(v.bottom, r.bottom);
                }
                return v;
              };
              const whole = (el: Element) => {
                const r = el.getBoundingClientRect();
                const v = seenIn(el);
                return (
                  r.left >= v.left - 0.5 &&
                  r.top >= v.top - 0.5 &&
                  r.right <= v.right + 0.5 &&
                  r.bottom <= v.bottom + 0.5
                );
              };
              const all = (q: string) => [...document.querySelectorAll(q)];
              const drawn = all('.dg-svg .dg-t, .dg-svg .dg-eq, .dg-svg .dg-hit');
              const lines = all(
                '.dg-printline, .dg-ref .dg-foot, .dg-ref .held-note, .dg-ref .dg-nav',
              );
              const nav = document.querySelector('.dg-ref .dg-nav')!.getBoundingClientRect();
              const foot = document.querySelector('.dg-ref .dg-foot')!.getBoundingClientRect();
              const last = document.querySelector('.dg-foot > span:last-child')!;
              return {
                meters: all('.dg-meter .dg-hit').filter(whole).length,
                cut: [...drawn, ...lines].filter((e) => !whole(e)).length,
                underBox: drawn.filter((e) => {
                  const r = e.getBoundingClientRect();
                  return (
                    r.left < nav.right - 0.5 &&
                    r.right > nav.left + 0.5 &&
                    r.top < nav.bottom - 0.5 &&
                    r.bottom > nav.top + 0.5
                  );
                }).length,
                underFoot: drawn.filter((e) => e.getBoundingClientRect().bottom > foot.top + 0.5)
                  .length,
                footCut: last.scrollWidth - last.clientWidth,
              };
            });
          await expect
            .poll(read)
            .toEqual({ meters, cut: 0, underBox: 0, underFoot: 0, footCut: 0 });
          // the frame stays off the paper, and one line says where and when
          await expect(page.locator('#topbar')).toBeHidden();
          await expect(page.locator('#library')).toBeHidden();
          await expect(page.locator('.dg-printline')).toBeVisible();
          // the card does not cut its drawing
          await expect(page.locator('.dg-area')).toHaveCSS('overflow', 'visible');
          const paper = { format: 'A4', landscape: way === 'landscape', printBackground: true };
          expect(sheets(await page.pdf({ ...paper, preferCSSPageSize: true }))).toEqual({
            pages: 1,
            wide: true,
          });
          // a portrait paper chosen in the dialog: Chrome still turns it, as the page asks
          expect(sheets(await page.pdf(paper))).toEqual({ pages: 1, wide: true });
        });
      }
});

// the Reports screens leave print rules behind, loaded for the rest of the visit
test('printed after "What\'s New" was open: all of the diagram on one page', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(addressOf('30'));
  await settled(oneLine(page));
  await page.locator('#topbar a', { hasText: /what's new/i }).click();
  await expect(page.locator('.dg-ref')).toHaveCount(0);
  await page.locator('#topbar a', { hasText: /diagrams/i }).click();
  await settled(oneLine(page));
  const pdf = await page.pdf({ format: 'A4', preferCSSPageSize: true });
  expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
  // the reports' own rules give the sheet a 12 mm margin
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize({ width: 1032, height: 703 });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const area = document.querySelector('.dg-area')!.getBoundingClientRect();
        const svg = document.querySelector('.dg-svg > svg')!.getBoundingClientRect();
        const foot = document.querySelector('.dg-foot')!.getBoundingClientRect();
        return {
          drawn: svg.height > 200,
          inCard: svg.bottom <= area.bottom + 0.5 && svg.right <= area.right + 0.5,
          onPage: foot.bottom <= innerHeight + 0.5,
        };
      }),
    )
    .toEqual({ drawn: true, inCard: true, onPage: true });
});

test.describe('v2 one-line diagram, the frame and the line on paper', () => {
  const PAPER = { width: 1123, height: 794 };
  /** The frame's parts, the line, and where the drawing stands. */
  const sheet = (page: Page) =>
    page.evaluate(() => {
      const shown = (q: string) => {
        const e = document.querySelector(q);
        return !!e && e.getClientRects().length > 0;
      };
      const box = (q: string) => {
        const r = document.querySelector(q)!.getBoundingClientRect();
        return [r.left, r.top, r.width, r.height].map(Math.round).join(' ');
      };
      return {
        frame: ['#topbar', '#library', '.dg-printline'].filter(shown),
        sky: getComputedStyle(document.querySelector('#body')!).backgroundImage,
        boxes: ['.dg-printline', '.dg-area', '.dg-svg > svg', '.dg-foot']
          .filter(shown)
          .map((q) => `${q} ${box(q)}`),
      };
    });

  async function onPaper(page: Page) {
    await page.emulateMedia({ media: 'print' });
    await page.setViewportSize(PAPER);
  }
  async function onScreen(page: Page) {
    await page.emulateMedia({ media: 'screen' });
    await page.setViewportSize({ width: 1366, height: 768 });
  }
  async function start(page: Page) {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.clock.install({ time: new Date('2026-12-15T07:45:00+05:00') });
    await page.goto(addressOf('30'));
    await settled(oneLine(page));
  }

  test('top bar, library and sky stay off the paper; on screen they are there', async ({
    page,
  }) => {
    await start(page);
    const screen = await sheet(page);
    expect(screen.frame).toEqual(['#topbar', '#library']);
    expect(screen.sky).toContain('url(');
    await onPaper(page);
    const paper = await sheet(page);
    expect(paper.frame).toEqual(['.dg-printline']);
    expect(paper.sky).toBe('none');
    await onScreen(page);
    expect((await sheet(page)).frame).toEqual(['#topbar', '#library']);
  });

  test('the line: the plant and the time of printing, once, and not on screen', async ({
    page,
  }) => {
    await start(page);
    const plant = (await page.locator('.tb-site').textContent())!.trim();
    expect(plant).not.toBe('');
    const line = page.locator('.dg-printline');
    await expect(line).toHaveCount(1);
    await expect(line).toBeHidden();
    // hours pass and no timer runs, as in a sleeping tab; then the person prints
    await page.clock.setSystemTime(new Date('2026-12-15T13:05:00+05:00'));
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    await onPaper(page);
    await expect(line).toBeVisible();
    await expect(line).toHaveText(new RegExp(`^${plant}\\s*Tue 15 Dec 2026\\s+13:05:\\d\\d PKT$`));
  });

  test('a long plant name is cut before the time, on one line of one page', async ({ page }) => {
    await start(page);
    await onPaper(page);
    const line = page.locator('.dg-printline');
    const height = (await line.boundingBox())!.height;
    for (const name of ['Plant '.repeat(40), 'P'.repeat(200)]) {
      await line.locator('.dg-printline-site').evaluate((e, n) => (e.textContent = n), name);
      const got = await line.evaluate((el) => {
        const site = el.querySelector('.dg-printline-site')!;
        const time = el.querySelector('.dg-printline-time')!;
        const t = time.getBoundingClientRect();
        return {
          cut: site.scrollWidth > site.clientWidth,
          dots: getComputedStyle(site).textOverflow,
          timeWhole: time.scrollWidth <= time.clientWidth && t.right <= innerWidth && t.left >= 0,
          before: site.getBoundingClientRect().right <= t.left,
          height: el.getBoundingClientRect().height,
        };
      });
      expect(got).toEqual({ cut: true, dots: 'ellipsis', timeWhole: true, before: true, height });
    }
    const pdf = await page.pdf({ format: 'A4', preferCSSPageSize: true });
    expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
  });

  test('the sheet is the same whether the Reports screens were opened before or not', async ({
    page,
  }) => {
    await start(page);
    const printed = async () => {
      await onPaper(page);
      const got = await sheet(page);
      await onScreen(page);
      return got;
    };
    const direct = await printed();
    for (const tab of [/^\s*reports\s*$/i, /what's new/i]) {
      await page.locator('#topbar a', { hasText: tab }).click();
      await expect(page.locator('.dg-ref')).toHaveCount(0);
      await page.locator('#topbar a', { hasText: /diagrams/i }).click();
      await settled(oneLine(page));
      expect(await printed(), String(tab)).toEqual(direct);
    }
  });
});

test.describe('v2 one-line diagram, low window and print', () => {
  /** Where the parts of the card stand. */
  const parts = (page: Page) =>
    page.evaluate(() => {
      const card = document.querySelector('.dg-ref > .gadget')!;
      const box = (e: Element) => {
        const r = e.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, height: r.height };
      };
      return {
        card: box(card),
        clipped: card.scrollHeight - card.clientHeight,
        // from the top, as they stand
        stack: ['.g-head', '.dg-zoom', '.dg-area', '.dg-foot', '.held-note'].map((name) => ({
          name,
          ...box(card.querySelector(name)!),
        })),
      };
    });

  // lower than 650 px: a phone on its side, and a small window
  for (const [w, h] of [
    [844, 390],
    [1366, 600],
  ] as const) {
    test(`at ${w}x${h} the card grows with the page, whole and with nothing over anything`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: w, height: h });
      await atNoteTime(page);
      await page.goto(addressOf('default'));
      await expect(page.getByTestId('held-note')).toBeVisible();
      await settled(oneLine(page));
      const got = await parts(page);
      // and it takes the height the window has: the drawing is not held at its least room while there is more
      expect(got.card.bottom).toBeGreaterThanOrEqual(h - 12);
      expect(got.clipped).toBeLessThanOrEqual(0);
      let above = got.card.top;
      for (const p of got.stack) {
        expect(p.top, p.name).toBeGreaterThanOrEqual(above - 0.5);
        expect(p.bottom, p.name).toBeLessThanOrEqual(got.card.bottom + 0.5);
        above = p.bottom;
      }
      // the drawing keeps its room
      expect(got.stack.find((p) => p.name === '.dg-area')!.height).toBeGreaterThanOrEqual(260);
      // the lines at the card's foot are reached by scrolling the page
      for (const line of [page.locator('.dg-foot'), page.getByTestId('held-note')]) {
        await line.scrollIntoViewIfNeeded();
        await expect(line).toBeInViewport({ ratio: 0.99 });
      }
    });
  }

  test('print shows the whole drawing, with the lines under it below it', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(addressOf('30'));
    const svg = oneLine(page);
    await expect(svg.locator('.dg-meter[data-device]')).toHaveCount(30);
    await settled(svg);
    // a larger zoom: on screen the card scrolls, so that there is something for print to cut
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.getByRole('button', { name: 'Zoom in' }).click();
    expect((await inCard(svg)).down).toBeGreaterThan(0);
    await page.emulateMedia({ media: 'print' });
    await settled(svg);
    const drawing = (await svg.boundingBox())!;
    const card = (await page.locator('.dg-area').boundingBox())!;
    expect(card.height).toBeGreaterThanOrEqual(drawing.height - 0.5);
    expect(drawing.y + drawing.height).toBeLessThanOrEqual(card.y + card.height + 0.5);
    const foot = (await page.locator('.dg-foot').boundingBox())!;
    expect(foot.y).toBeGreaterThanOrEqual(drawing.y + drawing.height - 0.5);
  });
});
