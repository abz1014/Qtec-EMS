import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const init = vi.fn();
vi.mock('echarts/core', () => ({ init: (...a: unknown[]) => init(...a), use: () => undefined }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: 'canvas' }));
vi.mock('echarts/features', () => ({ LegacyGridContainLabel: 'lgcl' }));
vi.mock('echarts/components', () => ({
  GridComponent: 'grid',
  TooltipComponent: 'tip',
  LegendComponent: 'legend',
}));
// the lazy chart chunk cannot be loaded (offline, stale deploy)
vi.mock('echarts/charts', () => {
  throw new Error('Failed to fetch dynamically imported module');
});

import { PresetChart } from './index';

describe('PresetChart when a chunk fails to load', () => {
  it('shows an error state instead of a blank chart, and never creates an instance', async () => {
    render(
      <PresetChart preset="bar" data={{ categories: ['a'], series: [{ name: 's', data: [1] }] }} />,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
    expect(init).not.toHaveBeenCalled();
  });
});
