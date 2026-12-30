import { expect, test, type Locator, type Page } from '@playwright/test';
import { ADVANCE_700, KERN_700, NOTE_500, WORD_600 } from '../src/design/faceplate/ownerWidths';
import { proportions } from './support/ownerProportions';
import { E2E_NOW } from './support/test';

// The owner's meter on the diagram in every state, with long names and large and negative figures, and the printed
// sheet. The states are set on the simulated site's own answers, so the page draws them as it would draw real ones.

interface Over {
  p?: number;
  i?: number;
  kwh?: number;
  coverage?: number;
  late?: boolean;
  priority?: 'high' | 'medium' | 'low';
  name?: string;
  off?: boolean;
}

declare class Stream {
  constructor(url: string);
  emit(type: string, data: unknown): void;
}

/** Rewrites the answers and live frames of the simulated site for the meters kept in `sessionStorage.over`. */
function rewrite() {
  const over = () =>
    JSON.parse(sessionStorage.getItem('over') ?? '{}') as Record<
      string,
      Record<string, never> & {
        p?: number;
        i?: number;
        kwh?: number;
        coverage?: number;
        late?: boolean;
        priority?: string;
        name?: string;
        off?: boolean;
      }
    >;
  const TAGS = { p_total: 'p', i_avg: 'i' } as const;
  type Reading = { v: number | null; q: number };
  const set = (id: string, tag: string, at: Reading) => {
    const o = over()[id];
    const k = TAGS[tag as keyof typeof TAGS];
    if (!o || !k) return;
    if (o[k] !== undefined) at.v = o[k]!;
    if (o.late) at.q = 1;
  };
  const walk = (x: unknown): void => {
    if (!x || typeof x !== 'object') return;
    const n = x as Record<string, unknown>;
    const o = typeof n.deviceId === 'string' ? over()[n.deviceId] : undefined;
    if (o) {
      if (o.priority && 'priority' in n) n.priority = o.priority;
      if (o.name && n.kind === 'meter') n.name = o.name;
      if ('total' in n) {
        if (o.kwh !== undefined) n.total = o.kwh;
        if (o.coverage !== undefined) n.coverage = o.coverage;
      }
    }
    Object.values(n).forEach(walk);
  };

  let fetcher = window.fetch.bind(window);
  Object.defineProperty(window, 'fetch', {
    configurable: true,
    get: () => fetcher,
    set: (real: typeof fetch) => {
      fetcher = async (...args) => {
        const r = await real(...args);
        if (!r.ok || !r.headers.get('content-type')?.includes('json')) return r;
        const body: unknown = await r.clone().json();
        walk(body);
        return new Response(JSON.stringify(body), { status: r.status, headers: r.headers });
      };
    },
  });
  // a meter that stops answering does so before the page's live stream opens
  let mock: unknown;
  Object.defineProperty(window, '__qtecMock', {
    configurable: true,
    get: () => mock,
    set: (hook: { setOnline: (id: string, on: boolean) => void }) => {
      mock = hook;
      for (const [id, o] of Object.entries(over())) if (o.off) hook.setOnline(id, false);
    },
  });
  let source: unknown = window.EventSource;
  Object.defineProperty(window, 'EventSource', {
    configurable: true,
    get: () => source,
    set: (Real: new (url: string) => Stream) => {
      source = class extends Real {
        override emit(type: string, data: unknown) {
          if (type === 'update') {
            const u = data as Reading & { device_id: string; key: string };
            set(u.device_id, u.key, u);
          }
          if (type === 'snapshot')
            for (const d of (data as { devices: { id: string; values: Record<string, Reading> }[] })
              .devices)
              for (const [tag, at] of Object.entries(d.values)) set(d.id, tag, at);
          super.emit(type, data);
        }
      };
    },
  });
}

const LONG = 'Ring frame department, north hall, feeder number 12';
const STATES: Over[] = [
  { priority: 'high', p: 1234567.89, i: -145.65, kwh: 9876543.21 },
  // long figures, with two decimals and with none
  { priority: 'medium', name: LONG, p: -99999.99, i: 10810, kwh: 1234567.89 },
  { priority: 'low', coverage: 0.1, name: 'Forklift Chargers', p: 123456789, i: 987654321 },
  { late: true, p: -999999.99, name: 'Compressor Room' },
  { p: 1234567890, i: 99999999.9, kwh: 123456789, name: 'W'.repeat(40) },
];
/** The last one stops answering. */
STATES.push({ off: true });
const METERS = STATES.length;

/**
 * The widths the meter is laid out with, for the messages: the name's is its advance, the status word's runs from
 * the left of its ink, the note's to the right of its ink (both a little off the drawn box even where all is well).
 */
const TABLE = { advance: ADVANCE_700, kern: KERN_700, word: WORD_600, note: NOTE_500 };

/** Every part of every plate lies on its plate, the name clear of the word, the badge clear of the name. */
const outside = (svg: Locator) =>
  svg.evaluate((el, table) => {
    const faults: string[] = [];
    /** A text's drawn width beside the one the meter is laid out with, both in px: said with a fault. */
    const widths = (e: Element) => {
      const t = e as SVGTextElement;
      const words = t.textContent!;
      const part = t.getAttribute('data-part');
      let em = part === 'live' ? table.word[words] : table.note[words];
      if (part === 'name') {
        let last = '';
        em = 0;
        for (const c of words.normalize('NFD').replace(/\p{M}/gu, '')) {
          em += table.advance.find(([, chars]) => chars.includes(c))?.[0] ?? 1000;
          em += table.kern.find(([, pairs]) => pairs.match(/../g)!.includes(last + c))?.[0] ?? 0;
          last = c;
        }
      }
      const ours = ((em ?? NaN) / 1000) * parseFloat(t.getAttribute('font-size')!);
      const drawn = t.getBoundingClientRect().width;
      return `"${words}" drawn ${drawn.toFixed(2)} px, calculated ${(ours * t.getScreenCTM()!.a).toFixed(2)} px`;
    };
    for (const m of el.querySelectorAll('.dg-meter[data-device]')) {
      const id = m.getAttribute('data-device')!;
      const plate = m.querySelector('.dg-hit')!.getBoundingClientRect();
      const box = (e: Element) => e.getBoundingClientRect();
      // a name is cut to its room by the drawing; what is checked is what can be seen of it
      for (const e of m.querySelectorAll(
        '.fp text, .fp use, .fp path[data-row], .fp path[data-part="left"], .fp circle',
      )) {
        let r = box(e);
        // the box of a text is the font's whole line, and at the name's size the empty part above the capitals
        // stands over the plate: the name's top is that of its capitals, 0.69 of the size above the baseline
        if (e.getAttribute('data-part') === 'name') {
          const t = e as SVGTextElement;
          const size = parseFloat(getComputedStyle(t).fontSize);
          const m = t.getScreenCTM()!;
          const top = m.d * (t.y.baseVal[0]!.value - 0.69 * size) + m.f;
          r = new DOMRect(r.left, top, r.width, r.bottom - top);
        }
        if (
          r.width &&
          (r.left < plate.left - 0.5 ||
            r.right > plate.right + 0.5 ||
            r.top < plate.top - 0.5 ||
            r.bottom > plate.bottom + 0.5)
        )
          faults.push(`${id}: "${e.textContent || e.tagName}" leaves the plate`);
      }
      const nameText = m.querySelector('.fp [data-part="name"]')!;
      const wordText = m.querySelector('.fp [data-part="live"]')!;
      const name = box(nameText);
      const word = box(wordText);
      const badge = m.querySelector('.fp [data-part="badge"]');
      if (name.right > word.left + 0.5)
        faults.push(
          `${id}: the name runs into the word by ${(name.right - word.left).toFixed(2)} px; ${widths(nameText)}; ${widths(wordText)}`,
        );
      if (badge && box(badge).right > name.left + 0.5)
        faults.push(`${id}: the badge over the name`);
      const note = m.querySelector('.fp [data-part="energy-label"]');
      const panel = box(m.querySelector('.fp [data-part="label-panel"]')!);
      if (note && box(note).right > panel.right + 0.5)
        faults.push(
          `${id}: the note leaves by ${(box(note).right - panel.right).toFixed(2)} px; ${widths(note)}`,
        );
    }
    return faults;
  }, TABLE);

const words = (svg: Locator, id: string) =>
  svg.evaluate((el, id) => {
    const m = el.querySelector(`.dg-meter[data-device="${id}"]`)!;
    const text = (q: string) => m.querySelector(q)?.textContent ?? '';
    return {
      word: text('.fp [data-part="live"]'),
      badge: text('.fp [data-part="badge"]'),
      note: text('.fp [data-part="energy-label"]'),
      rows: [...m.querySelectorAll('.fp path[data-row]')].map((p) => p.getAttribute('data-text')),
    };
  }, id);

async function staged(page: Page, plant: string) {
  // the clock runs from the middle of a shift: early in a shift too little time has passed for "partial"
  await page.clock.install({ time: E2E_NOW });
  await page.addInitScript(rewrite);
  await page.setViewportSize({ width: 1720, height: 900 });
  await page.goto(`/diagrams/one-line?ui=v2&plant=${plant}`);
  const meters = page.locator('.dg-ref .dg-meter[data-device]');
  await expect(meters.first()).toBeVisible();
  const ids = (await meters.evaluateAll((all) => all.map((m) => m.getAttribute('data-device')!)))
    .slice(0, METERS)
    .filter(Boolean);
  await page.evaluate(
    ([ids, states]) => {
      const list = ids as string[];
      sessionStorage.setItem(
        'over',
        JSON.stringify(Object.fromEntries((states as object[]).map((s, i) => [list[i], s]))),
      );
      const mock = (
        window as unknown as {
          __qtecMock: {
            setFault: (id: string, f: string) => void;
          };
        }
      ).__qtecMock;
      for (const id of list.slice(0, 3)) mock.setFault(id, 'undervoltage');
    },
    [ids, STATES] as const,
  );
  await page.reload();
  await expect(meters.first()).toBeVisible();
  return ids;
}

test.describe('v2 one-line diagram, the owner’s meter in every state', () => {
  for (const plant of ['image', '30'])
    test(`plant=${plant}: all of it on its plate, on screen, in Maximize and on paper`, async ({
      page,
    }) => {
      test.setTimeout(150_000);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const ids = await staged(page, plant);
      const svg = page.locator('.dg-ref .dg-svg > svg');
      await expect
        .poll(async () => (await words(svg, ids[METERS - 1]!)).word, { timeout: 60_000 })
        .toBe('Offline');
      for (const [i, letter] of ['H', 'M', 'L'].entries())
        await expect
          .poll(async () => (await words(svg, ids[i]!)).badge, { timeout: 60_000 })
          .toBe(letter);
      await expect.poll(async () => (await words(svg, ids[3]!)).word).toBe('Late');
      await expect
        .poll(async () => (await words(svg, ids[2]!)).note, { timeout: 60_000 })
        .toBe('Shift, partial');
      await page.waitForTimeout(1500);
      const shown = await Promise.all(ids.map((id) => words(svg, id)));
      console.log(`${plant}: ${JSON.stringify(shown)}`);
      expect(shown[METERS - 1]!.rows).toEqual(['----', '----', '----']);
      expect(shown[1]!.rows).toEqual(['-99999.99', '10810.00', '1234567.89']);
      expect(shown[2]!.rows.slice(0, 2)).toEqual(['123456789', '987654321']);

      // only the meter with missing data says so: under E, and in the hover box's and the spoken words
      const meter = (id: string) => page.locator(`.dg-ref .dg-meter[data-device="${id}"]`);
      expect(await svg.locator('.fp [data-part="energy-label"]').allTextContents()).toEqual([
        'Shift, partial',
      ]);
      const partial = ids[2]!;
      await expect(meter(partial).locator('.dg-hit')).toHaveAttribute('aria-label', /, partial/);
      await expect(meter(partial).locator('.fp title')).toContainText(', partial');
      await expect(meter(ids[1]!).locator('.dg-hit')).not.toHaveAttribute('aria-label', /partial/);
      await meter(partial).locator('.dg-hit').hover();
      await expect(page.locator('.dg-ref .dg-tip')).toContainText(', partial');
      await page.mouse.move(0, 0);

      const check = async (root: Locator, when: string) => {
        await page.evaluate(() => document.fonts.ready);
        expect.soft(await outside(root), when).toEqual([]);
        expect.soft(await proportions(root), when).toEqual([]);
      };
      await check(svg, 'screen');
      await page.screenshot({ path: `e2e/test-results/w10own-states-${plant}-screen.png` });
      await page.getByRole('button', { name: 'Maximize' }).click();
      const dialog = page.getByRole('dialog').locator('.dg-svg > svg');
      await expect(dialog).toBeVisible();
      await page.waitForTimeout(2000);
      await check(dialog, 'Maximize');
      await page.screenshot({ path: `e2e/test-results/w10own-states-${plant}-maximize.png` });
      await page.keyboard.press('Escape');
      await page.emulateMedia({ media: 'print' });
      await page.setViewportSize({ width: 1123, height: 794 });
      await page.waitForTimeout(1500);
      await check(svg, 'print');
      await page.screenshot({ path: `e2e/test-results/w10own-states-${plant}-print.png` });
      expect(errors).toEqual([]);
    });
});

/** The printed sheet: one landscape page with every meter; the smallest letter is reported, in points. */
test.describe('v2 one-line diagram, the owner’s meter on paper', () => {
  for (const [plant, meters] of [
    ['image', 7],
    ['20', 20],
    ['30', 30],
  ] as const)
    test(`plant=${plant}: one A4 sheet with all ${meters} meters`, async ({ page }) => {
      await page.setViewportSize({ width: 1366, height: 768 });
      await page.clock.setFixedTime(E2E_NOW);
      await page.goto(`/diagrams/one-line?ui=v2&plant=${plant}`);
      const svg = page.locator('.dg-ref .dg-svg > svg');
      await expect(svg.locator('.dg-meter[data-device]')).toHaveCount(meters);
      await page.waitForTimeout(3000);
      await page.emulateMedia({ media: 'print' });
      const pdf = await page.pdf({
        path: `e2e/test-results/w10own-${plant}.pdf`,
        format: 'A4',
        preferCSSPageSize: true,
        printBackground: true,
      });
      const text = pdf.toString('latin1');
      expect(text.match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
      const box = /\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)/.exec(text)!;
      expect(Number(box[1])).toBeGreaterThan(Number(box[2]));
      // the sheet at 96 px to the inch: without margins, and with 10 mm on every side
      for (const [margin, width, height] of [
        [0, 1123, 794],
        [10, 1047, 718],
      ] as const) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(1500);
        const got = await svg.evaluate((el: SVGSVGElement) => {
          const seen = (e: Element) => {
            const r = e.getBoundingClientRect();
            return r.width > 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
          };
          const letters = (q: string) =>
            Math.min(
              ...[...el.querySelectorAll<SVGTextElement>(q)]
                .filter((t) => t.textContent!.trim())
                .map((t) => parseFloat(getComputedStyle(t).fontSize) * t.getScreenCTM()!.d),
            );
          return {
            meters: [...el.querySelectorAll('.dg-meter .dg-hit')].filter(seen).length,
            notes: [...el.querySelectorAll('.fp [data-part="energy-label"]')].filter(seen).length,
            foot: seen(document.querySelector('.dg-ref .dg-foot')!),
            inside: letters('.fp text'),
            outside: letters('text:not(.fp text):not(.dg-equipment text)'),
          };
        });
        // a whole shift needs no words: a plant without missing data has no note
        expect.soft([got.meters, got.notes, got.foot]).toEqual([meters, 0, true]);
        console.log(
          `print ${plant}, ${margin} mm margins: smallest letter in a meter ${(got.inside * 0.75).toFixed(1)} pt, outside ${(got.outside * 0.75).toFixed(1)} pt`,
        );
        await page.screenshot({
          path: `e2e/test-results/w10own-print-${plant}-${margin}mm.png`,
        });
      }
    });
});
