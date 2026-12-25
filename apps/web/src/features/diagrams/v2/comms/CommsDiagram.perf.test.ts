import { cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { CommsDiagram } from './CommsDiagram';
import { buildCommsModel } from './model';
import { genTopology } from './testData';

// Timing: run alone by `pnpm bench`, so other tests cannot slow it. A .ts file, because only *.perf.test.ts is
// kept out of the normal run (vite.config.ts).
const NOW = Date.UTC(2026, 11, 7, 10, 0, 0);

describe('CommsDiagram speed', () => {
  it('renders 200 meters in under 500 ms (best of 5)', () => {
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const model = buildCommsModel(genTopology(8, 25, { now: NOW }), new Map(), NOW);
      const t0 = performance.now();
      const { container } = render(
        createElement(
          MemoryRouter,
          null,
          createElement(CommsDiagram, { model, onOpen: () => undefined }),
        ),
      );
      times.push(performance.now() - t0);
      expect(container.querySelectorAll('.cm-meter')).toHaveLength(200);
      cleanup();
    }
    console.info(`comms diagram, 200 meters: best ${Math.min(...times).toFixed(0)} ms`);
    expect(Math.min(...times)).toBeLessThan(500);
  });
});
