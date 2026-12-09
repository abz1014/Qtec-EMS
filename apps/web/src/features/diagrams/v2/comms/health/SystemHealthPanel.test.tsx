import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { Health } from '@qtech-ems/contracts';
import { buildCommsModel } from '../model';
import { genTopology } from '../testData';
import { SystemHealthPanel } from './SystemHealthPanel';

const NOW = Date.UTC(2026, 11, 7, 10, 0, 0);
let health: { data?: Health; isError: boolean } = { isError: false };
let alarms: { data?: { items: unknown[]; nextCursor: string | null }; isError: boolean } = {
  isError: false,
};
vi.mock('./api', () => ({
  useServerHealth: () => health,
  useSystemHealthAlarms: () => alarms,
}));
vi.mock('@/shared/site', () => ({ useActiveSite: () => ({ siteId: 's1' }) }));

const ok: Health = {
  status: 'ok',
  db: 'up',
  live: 'up',
  version: 'x',
  alarmWrites: { queued: 1, coalesced: 2, extremesMerged: 0, dropped: 3, deadLetters: 0 },
};
const comms = (off?: (id: string) => boolean) =>
  buildCommsModel(genTopology(1, 3, { offline: off, now: NOW }), new Map(), NOW);
const show = (c = comms()) =>
  render(
    <MemoryRouter>
      <SystemHealthPanel comms={c} />
    </MemoryRouter>,
  );

describe('SystemHealthPanel', () => {
  it('every state has an icon and a word, and the counters and alarm counts are shown', () => {
    health = { data: ok, isError: false };
    alarms = {
      data: {
        items: [
          { kind: 'comm_loss', state: 'active' },
          { kind: 'comm_loss', state: 'active' },
          { kind: 'stale', state: 'active' },
        ],
        nextCursor: null,
      },
      isError: false,
    };
    const { container } = show(comms((id) => id === 'dev-1-2'));
    const panel = screen.getByTestId('comms-health');
    for (const s of panel.querySelectorAll('.hp-state')) {
      expect(s.querySelector('svg .cm-ico')).toBeTruthy();
      expect(s.textContent?.trim()).toMatch(/^(OK|Attention|Problem|Unknown)$/);
    }
    expect(within(screen.getByTestId('health-comm-loss')).getByText('2')).toBeTruthy();
    expect(within(screen.getByTestId('health-stale')).getByText('1')).toBeTruthy();
    expect(screen.getByTestId('health-writes-dropped').getAttribute('data-state')).toBe('bad');
    expect(screen.getByTestId('health-writes-dropped').textContent).toContain('Problem');
    expect(screen.getByTestId('health-writes-coalesced').textContent).toContain('2');
    expect(screen.getByTestId('health-offline').textContent).toContain('Meter 1.2');
    expect(container.querySelector('a[href="/diagrams/device/dev-1-2"]')).toBeTruthy();
  });

  it('carries the hint about host names in connection ids and no endpoint text', () => {
    health = { data: ok, isError: false };
    alarms = { data: { items: [], nextCursor: null }, isError: false };
    show();
    expect(screen.getByTestId('health-hint').textContent).toMatch(/host name or an IP/);
    expect(screen.getByTestId('health-offline-none')).toBeTruthy();
  });

  it('says so when the alarm engine reports no counters', () => {
    health = { data: { ...ok, alarmWrites: undefined }, isError: false };
    alarms = { isError: true };
    show();
    expect(screen.getByTestId('health-writes-none').textContent).toBe(
      'The counters could not be read.',
    );
    expect(screen.getByTestId('health-comm-loss').textContent).toContain('Unknown');
  });

  it('an older API without alarmWrites says so and shows a dash per counter', () => {
    health = { data: { ...ok, alarmWrites: undefined }, isError: false };
    alarms = { data: { items: [], nextCursor: null }, isError: false };
    const { container } = show();
    expect(screen.getByTestId('health-writes-none').textContent).toBe('No write counters reported');
    expect(container.textContent).not.toContain('not running');
    expect(
      [...container.querySelectorAll('.hp-counters .hp-counter-n')].map((n) => n.textContent),
    ).toEqual(['–', '–', '–', '–', '–']);
  });
});
