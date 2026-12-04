import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from '@testing-library/react';
import { HIERARCHY_ICONS } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import {
  DEVICE_STATUS,
  GLYPH_HEX,
  LoadIcon,
  PRIORITY_STATUS,
  SLD_NAMES,
  SldSymbol,
  UI_ICON_NAMES,
  UiIcon,
  deviceStatus,
  priorityStatus,
  resolveLoadIcon,
  worstPriority,
  worstStatus,
} from './index';
import { SLD_SVG } from './sldMarkup';
import { UI_ICON_INNER } from './uiIconMarkup';

const root = resolve(__dirname, '../../../../..');
const norm = (s: string) => s.replace(/\s+/g, ' ').replace(/> </g, '><').trim();
const tokensCss = readFileSync(resolve(__dirname, '../tokens.css'), 'utf8');

function lum(hex: string) {
  const c = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
const contrastOnWhite = (hex: string) => 1.05 / (lum(hex) + 0.05);

describe('SLD symbols', () => {
  it.each(SLD_NAMES)('%s markup equals the mockup snapshot', (n) => {
    const file = readFileSync(
      resolve(root, `tools/redesign/mockup-snapshot/assets/icons/sld/${n}.svg`),
      'utf8',
    );
    expect(norm(SLD_SVG[n])).toBe(norm(file));
  });

  it('renders the unchanged svg and a custom size', () => {
    const { container } = render(<SldSymbol name="motor" size={24} off />);
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('width')).toBe('24');
    expect(svg.getAttribute('viewBox')).toBe('0 0 48 48');
    expect(svg.getAttribute('stroke')).toBe('#111');
    expect((container.firstChild as HTMLElement).style.filter).toContain('grayscale');
  });

  it('has a load icon for every HIERARCHY_ICONS value and a generic fallback', () => {
    for (const k of HIERARCHY_ICONS) {
      expect(SLD_NAMES).toContain(k);
      const { container } = render(<LoadIcon icon={k} />);
      expect(container.querySelector(`[data-sld="${k}"]`)).not.toBeNull();
    }
    expect(resolveLoadIcon('toaster')).toBe('generic');
    expect(resolveLoadIcon(undefined)).toBe('generic');
  });
});

describe('UI icons', () => {
  it('match the mockup util.js source', () => {
    const src = readFileSync(
      resolve(root, 'tools/redesign/mockup-snapshot/js/core/util.js'),
      'utf8',
    );
    for (const n of UI_ICON_NAMES) {
      const m = new RegExp(String.raw`^\s+${n}: (.*?),?\r?$`, 'm').exec(src)!;
      expect(m).not.toBeNull();
      expect(m[1]!.includes(UI_ICON_INNER[n])).toBe(true);
    }
    expect(UI_ICON_NAMES.length).toBe(src.match(/^\s+\w+: (ic\(|'<svg)/gm)!.length);
  });

  it('renders stroke icons with currentColor and kebab filled', () => {
    const a = render(<UiIcon name="search" />).container.querySelector('svg')!;
    expect(a.getAttribute('stroke')).toBe('currentColor');
    expect(a.getAttribute('width')).toBe('18');
    const k = render(<UiIcon name="kebab" />).container.querySelector('svg')!;
    expect(k.getAttribute('fill')).toBe('currentColor');
  });
});

describe('status mapping', () => {
  it('hides retired and hatches offline / comm-lost / no-data', () => {
    expect(DEVICE_STATUS.retired.hidden).toBe(true);
    expect(DEVICE_STATUS.offline.hatch).toBe(true);
    expect(DEVICE_STATUS['comm-lost'].hatch).toBe(true);
    expect(DEVICE_STATUS.online.hatch).toBe(false);
  });

  it('unknown state is never online', () => {
    expect(deviceStatus('weird').label).toBe('No communication');
    expect(deviceStatus(null).label).toBe('No communication');
    expect(deviceStatus('comm_lost')).toBe(DEVICE_STATUS['comm-lost']);
  });

  it('worstStatus ranks and ignores retired', () => {
    expect(worstStatus(['online', 'stale', 'offline'])).toBe('offline');
    expect(worstStatus(['online', 'comm-lost', 'offline'])).toBe('comm-lost');
    expect(worstStatus(['retired', 'online'])).toBe('online');
    expect(worstStatus(['retired'])).toBe('no-data');
    expect(worstStatus([])).toBe('no-data');
  });

  it('priority table and worstPriority', () => {
    expect(priorityStatus('high').token).toBe('--p-hi');
    expect(priorityStatus('medium').token).toBe('--p-med');
    expect(priorityStatus('low').token).toBe('--p-lo');
    expect(priorityStatus('zzz').label).toBe('Info');
    expect(Object.values(PRIORITY_STATUS).every((m) => m.shape && m.label)).toBe(true);
    expect(worstPriority(['low', 'high', 'info'])).toBe('high');
    expect(worstPriority([])).toBeNull();
  });

  it('glyph colours match tokens.css and reach 3:1 on white', () => {
    const all = [...Object.values(DEVICE_STATUS), ...Object.values(PRIORITY_STATUS)];
    for (const m of all) {
      const hex = GLYPH_HEX[m.glyphToken];
      expect(hex, m.glyphToken).toBeDefined();
      const decl = new RegExp(String.raw`${m.glyphToken}:\s*(#[0-9a-fA-F]{6})`).exec(tokensCss)!;
      expect(decl[1]!.toLowerCase()).toBe(hex);
      expect(contrastOnWhite(hex!)).toBeGreaterThanOrEqual(3);
    }
  });
});
