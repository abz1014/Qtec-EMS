import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CommsDiagram } from './CommsDiagram';
import { CommsTree } from './CommsTree';
import { buildCommsModel } from './model';
import { genTopology } from './testData';

const NOW = Date.UTC(2026, 11, 7, 10, 0, 0);
const model = (
  conns: number,
  per: number,
  offline?: (id: string) => boolean,
  type?: 'modbus_tcp',
) => buildCommsModel(genTopology(conns, per, { offline, type, now: NOW }), new Map(), NOW);

describe('CommsDiagram', () => {
  it('draws server, collector, connections and a focusable link per meter', () => {
    const onOpen = vi.fn();
    const { container } = render(<CommsDiagram model={model(2, 3)} onOpen={onOpen} />);
    expect(screen.getByRole('group', { name: 'Communications diagram' })).toBeTruthy();
    expect(container.querySelectorAll('.cm-meter .cm-hit[role="link"][tabindex="0"]')).toHaveLength(
      6,
    );
    expect(screen.getByTestId('comms-conn-conn-1')).toBeTruthy();
    expect(screen.getByTestId('comms-collector')).toBeTruthy();
    const first = container.querySelector('.cm-meter[data-device="dev-1-2"] .cm-hit')!;
    fireEvent.keyDown(first, { key: 'Enter' });
    fireEvent.click(first);
    expect(onOpen).toHaveBeenNthCalledWith(1, 'dev-1-2');
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('offline is hatched, worded and given a "!" icon, not colour alone', () => {
    const { container } = render(
      <CommsDiagram model={model(1, 3, (id) => id === 'dev-1-2')} onOpen={() => undefined} />,
    );
    const off = container.querySelector('.cm-meter[data-device="dev-1-2"]')!;
    expect(off.getAttribute('data-status')).toBe('offline');
    expect(off.querySelector('.dg-hatch')).toBeTruthy();
    expect(off.querySelector('.cm-ico.bad')).toBeTruthy();
    expect(off.textContent).toContain('Offline');
    expect(off.querySelector('.cm-hit')!.getAttribute('aria-label')).toContain('offline');
    const ok = container.querySelector('.cm-meter[data-device="dev-1-1"]')!;
    expect(ok.querySelector('.dg-hatch')).toBeNull();
    expect(ok.querySelector('.cm-ico.ok')).toBeTruthy();
  });

  it('labels each connection with its type and gives each type its own dash', () => {
    const t = genTopology(3, 1, { type: 'modbus_tcp', now: NOW });
    t.connections[1]!.type = 'modbus_rtu';
    t.connections[2]!.type = 'modbus_rtu_over_tcp';
    const { container } = render(
      <CommsDiagram model={buildCommsModel(t, new Map(), NOW)} onOpen={() => undefined} />,
    );
    const text = container.textContent ?? '';
    for (const l of ['Modbus TCP', 'Modbus RTU', 'RTU over TCP']) expect(text).toContain(l);
    const dashes = [...container.querySelectorAll('path[data-type]')].map((p) =>
      p.getAttribute('stroke-dasharray'),
    );
    expect(new Set(dashes).size).toBe(3);
  });

  it('the fallback grouping (unknown type) is labelled, not hidden', () => {
    const { container } = render(<CommsDiagram model={model(2, 1)} onOpen={() => undefined} />);
    expect(container.textContent).toContain('Type not reported');
  });

  it('renders 200 meters in under 500 ms', () => {
    const m = model(8, 25);
    const t0 = performance.now();
    const { container } = render(<CommsDiagram model={m} onOpen={() => undefined} />);
    const ms = performance.now() - t0;
    expect(container.querySelectorAll('.cm-meter')).toHaveLength(200);
    expect(ms).toBeLessThan(500);
  });
});

describe('CommsTree (under 768 px)', () => {
  it('is a role=tree with one tab stop, arrow keys, and Enter opening a meter', () => {
    const onOpen = vi.fn();
    render(<CommsTree model={model(1, 2, (id) => id === 'dev-1-2')} onOpen={onOpen} />);
    expect(screen.getByRole('tree', { name: 'Communications' })).toBeTruthy();
    const items = screen.getAllByRole('treeitem');
    expect(items.filter((i) => i.tabIndex === 0)).toHaveLength(1);
    items[0]!.focus();
    fireEvent.keyDown(items[0]!, { key: 'ArrowDown' });
    expect(document.activeElement?.getAttribute('data-tid')).toBe('collector');
    const meter = items.find((i) => i.dataset.tid === 'dev:dev-1-2')!;
    expect(meter.className).toContain('off');
    expect(meter.textContent).toContain('Offline');
    fireEvent.keyDown(meter, { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledWith('dev-1-2');
  });

  it('Left closes a connection and Right opens it again', () => {
    render(<CommsTree model={model(1, 2)} onOpen={() => undefined} />);
    const conn = () =>
      screen.getAllByRole('treeitem').find((i) => i.dataset.tid === 'conn:conn-1')!;
    expect(conn().getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(conn(), { key: 'ArrowLeft' });
    expect(conn().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryAllByRole('treeitem').some((i) => i.dataset.tid?.startsWith('dev:'))).toBe(
      false,
    );
    fireEvent.keyDown(conn(), { key: 'ArrowRight' });
    expect(conn().getAttribute('aria-expanded')).toBe('true');
  });
});
