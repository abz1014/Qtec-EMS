import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Page } from './support/test';
import { watchPage } from './support/watch';

/**
 * Live values are collected for 0.2 s and drawn once. The server sends one SSE message per value, so this
 * spec needs Chromium's own EventSource with messages arriving one by one over HTTP: a small server here
 * sends them, and the mock build's replacement of `window.EventSource` is ignored.
 *
 * The page clock is paused while values are sent, so the collecting time cannot end until the spec moves the
 * clock. The number of redraws therefore does not depend on how fast the machine is.
 */
const METERS = '/diagrams/meter-list?ui=v2';
const FRAMES = 500;

interface Meter {
  id: string;
  name: string;
  online: boolean;
  values: Record<string, { value: number | null; quality: number; time: string }>;
}

let server: Server;
let streamUrl: string;
let stream: ServerResponse | undefined;

test.beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Access-Control-Allow-Origin': '*',
    });
    res.flushHeaders();
    stream = res;
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  streamUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/live`;
});

test.afterAll(async () => {
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
});

const send = (type: string, data: unknown) =>
  stream!.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);

type Probe = { __updates: number; __redraws: Record<string, number> };
const updates = (page: Page) =>
  page.evaluate(() => (window as unknown as Probe).__updates as number);
const redraws = (page: Page) =>
  page.evaluate(() => Object.values((window as unknown as Probe).__redraws));

test('a burst of single messages redraws each part of the page once', async ({ page }) => {
  const { consoleEntries } = watchPage(page);
  await page.addInitScript((url) => {
    const probe = window as unknown as Probe;
    probe.__updates = 0;
    const Native = window.EventSource;
    class TestSource extends Native {
      constructor() {
        super(url);
        this.addEventListener('update', () => probe.__updates++);
      }
    }
    Object.defineProperty(window, 'EventSource', {
      configurable: true,
      get: () => TestSource,
      set: () => undefined, // the mock layer assigns its own: ignored
    });
  }, streamUrl);

  stream = undefined;
  await page.goto(METERS);
  await expect.poll(() => stream !== undefined).toBe(true);

  const meters = await page.evaluate(async () => {
    const res = await fetch('/api/v1/overview');
    return ((await res.json()) as { devices: Meter[] }).devices;
  });
  const online = meters.filter((m) => m.online);
  expect(online.length).toBeGreaterThanOrEqual(3);
  const base = Math.max(
    ...meters.flatMap((m) => Object.values(m.values).map((v) => Date.parse(v.time))),
  );
  let seq = 0;
  const reading = () => new Date(base + ++seq * 10).toISOString(); // every sample newer than the last
  send('snapshot', {
    devices: meters.map((m) => ({
      id: m.id,
      online: m.online,
      values: Object.fromEntries(
        Object.entries(m.values).map(([k, v]) => [
          k,
          { v: k === 'p_total' && m.online ? 7 : v.value, q: v.quality, t: v.time },
        ]),
      ),
    })),
  });

  const card = (m: Meter) => page.locator('.ml-card', { hasText: m.name });
  const kw = (m: Meter) => card(m).locator('.ml-kw');
  for (const m of online) await expect(kw(m)).toHaveText('7.0 kW');
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(500);

  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  // one observer per card: its callback runs once for each redraw that changed that card
  await page.evaluate(() => {
    const probe = window as unknown as Probe;
    probe.__redraws = {};
    document.querySelectorAll('.ml-card').forEach((el, i) => {
      probe.__redraws[i] = 0;
      new MutationObserver(() => probe.__redraws[i]!++).observe(el, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
    });
  });

  // FRAMES separate messages, one write each, one value each
  const last = new Map<string, number>();
  for (let i = 1; i <= FRAMES; i++) {
    const m = online[i % online.length]!;
    last.set(m.id, i);
    send('update', { device_id: m.id, key: 'p_total', v: i, q: 0, t: reading() });
    if (i % 50 === 0) await new Promise((ok) => setImmediate(ok));
  }
  await expect.poll(() => updates(page)).toBe(FRAMES);

  // all have arrived and nothing is drawn until the collecting time ends
  expect(await redraws(page)).toEqual(meters.map(() => 0));
  await page.clock.runFor(199);
  expect(await redraws(page)).toEqual(meters.map(() => 0));
  await page.clock.runFor(1);
  for (const m of online) await expect(kw(m)).toHaveText(`${last.get(m.id)}.0 kW`);
  // one redraw for each card that got values, none for the others
  expect((await redraws(page)).sort()).toEqual(meters.map((m) => (m.online ? 1 : 0)).sort());

  // a device going offline right after values shows at once, after them, with the clock still paused
  const [first, second] = online as [Meter, Meter];
  send('update', { device_id: second.id, key: 'p_total', v: 901, q: 0, t: reading() });
  send('device', { device_id: first.id, online: false });
  await expect(card(first).locator('.dg2-pill')).toHaveText('Offline');
  await expect(kw(second)).toHaveText('901.0 kW');

  // values still waiting while the app navigates away and back
  send('update', { device_id: second.id, key: 'p_total', v: 902, q: 0, t: reading() });
  await expect.poll(() => updates(page)).toBe(FRAMES + 2);
  await card(second).click();
  await expect(page).toHaveURL(new RegExp(`/diagrams/device/${second.id}`));
  await page.clock.resume();
  await page.goBack();
  await expect(kw(second)).toHaveText('902.0 kW');
  await expect(card(first).locator('.dg2-pill')).toHaveText('Offline');
  expect(
    consoleEntries.filter((e) => e.kind === 'page-error' || e.kind === 'console-error'),
  ).toEqual([]);
});
