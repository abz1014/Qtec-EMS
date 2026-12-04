#!/usr/bin/env node
// Pulls design tokens, element boxes and visible text for every mockup route into one JSON file.
//   node tools/redesign/extract-mockup-spec.mjs [--out <file>] [--mockup-dir <dir>] [--port 5305] [--sizes 1920x1080,1366x768]
// Output (default fidelity-report/mockup-spec.json, gitignored): { tokens, routes: { "<id>": { "<size>": { boxes, text } } } }
// The mockup is only read (served statically); nothing is written to it.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { DEFAULT_CLOCK } from './lib/capture.mjs';
import { BOX_SPECS, parseSize, routeUrl, ROUTES, SIZES } from './lib/routes.mjs';
import { startStaticServer } from './lib/server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Parse `--name: value;` declarations of the :root block of base.css into { name: value }. */
export function parseRootTokens(css) {
  const root = /:root\s*\{([\s\S]*?)\n\}/.exec(css);
  const tokens = {};
  if (!root) return tokens;
  for (const m of root[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) tokens[m[1]] = m[2].trim();
  return tokens;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { values: o } = parseArgs({
    options: {
      out: { type: 'string', default: path.join(here, '..', '..', 'fidelity-report', 'mockup-spec.json') },
      'mockup-dir': { type: 'string', default: path.join(here, 'mockup-snapshot') },
      port: { type: 'string', default: '5305' },
      sizes: { type: 'string' },
    },
  });
  const sizes = o.sizes ? o.sizes.split(',').map(parseSize) : SIZES;
  const tokens = parseRootTokens(await readFile(path.join(o['mockup-dir'], 'css', 'base.css'), 'utf8'));
  const server = await startStaticServer(o['mockup-dir'], Number(o.port));
  const browser = await chromium.launch();
  try {
    const routes = {};
    for (const route of ROUTES) {
      routes[route.id] = { name: route.name, hash: route.mockup, sizes: {} };
      for (const size of sizes) {
        const context = await browser.newContext({ viewport: size, timezoneId: 'Asia/Karachi', locale: 'en-GB' });
        const page = await context.newPage();
        await page.clock.install({ time: new Date(DEFAULT_CLOCK) });
        await page.goto(routeUrl(route, server.url, 'mockup'));
        await page.waitForFunction(() => document.querySelector('#content')?.children.length > 0);
        for (const s of route.steps ?? []) await page.click(s.click);
        await page.waitForTimeout(800);
        routes[route.id].sizes[`${size.width}x${size.height}`] = await page.evaluate((specs) => {
          const boxes = {};
          for (const s of specs) {
            boxes[s.name] = [...document.querySelectorAll(s.sel)]
              .map((el) => ({ el, r: el.getBoundingClientRect() }))
              .filter(({ r }) => r.width > 0 && r.height > 0)
              .map(({ el, r }) => {
                const cs = getComputedStyle(el);
                return {
                  x: r.x, y: r.y, width: r.width, height: r.height,
                  font: `${cs.fontSize} ${cs.fontWeight} ${cs.fontFamily}`, color: cs.color, background: cs.backgroundColor,
                };
              });
          }
          const text = [...document.querySelectorAll('h1,h2,h3,.g-title,.g-sub,.tab,.lib-item,th,button')]
            .map((e) => e.textContent.replace(/\s+/g, ' ').trim())
            .filter(Boolean);
          return { boxes, text: [...new Set(text)] };
        }, BOX_SPECS);
        await context.close();
      }
    }
    await mkdir(path.dirname(o.out), { recursive: true });
    await writeFile(o.out, JSON.stringify({ clock: DEFAULT_CLOCK, tokens, routes }, null, 2));
    console.log(`wrote ${o.out} (${Object.keys(tokens).length} tokens, ${Object.keys(routes).length} routes)`);
  } finally {
    await browser.close();
    await server.close();
  }
}
