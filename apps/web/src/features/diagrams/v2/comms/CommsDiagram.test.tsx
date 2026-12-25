import { fireEvent, render, screen } from '@testing-library/react';
import { Profiler, type ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { CommsDiagram } from './CommsDiagram';
import { CommsTree } from './CommsTree';
import { GEO, layoutOf, titleRoom } from './layout';
import { buildCommsModel } from './model';
import { genTopology } from './testData';

const NOW = Date.UTC(2026, 11, 7, 10, 0, 0);
/** DOM elements one meter may add to the diagram. */
const PER_METER = 12;
/** DOM elements not tied to a meter at 8 connections: 130 today (2530 in all, 200 of them meters at 12 each), plus room for small changes. */
const OTHER_ELEMENTS = 300;
const model = (
  conns: number,
  per: number,
  offline?: (id: string) => boolean,
  type?: 'modbus_tcp',
) => buildCommsModel(genTopology(conns, per, { offline, type, now: NOW }), new Map(), NOW);
const r = (ui: ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe('CommsDiagram', () => {
  it('draws server, collector, connections and a real link per meter', () => {
    const onOpen = vi.fn();
    const { container } = r(<CommsDiagram model={model(2, 3)} onOpen={onOpen} />);
    expect(screen.getByRole('group', { name: 'Communications diagram' })).toBeTruthy();
    expect(
      container.querySelectorAll('.cm-meter a.cm-link[href^="/diagrams/device/"]'),
    ).toHaveLength(6);
    expect(screen.getByTestId('comms-conn-conn-1')).toBeTruthy();
    expect(screen.getByTestId('comms-collector')).toBeTruthy();
    const a = container.querySelector('.cm-meter[data-device="dev-1-2"] a.cm-link')!;
    expect(a.getAttribute('href')).toBe('/diagrams/device/dev-1-2');
    // a plain click navigates in-app; a modified click is left to the browser
    expect(fireEvent.click(a)).toBe(false);
    expect(onOpen).toHaveBeenCalledWith('dev-1-2');
    expect(fireEvent.click(a, { ctrlKey: true })).toBe(true);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('offline is hatched, worded and given a "!" icon, not colour alone', () => {
    const { container } = r(
      <CommsDiagram model={model(1, 3, (id) => id === 'dev-1-2')} onOpen={() => undefined} />,
    );
    const off = container.querySelector('.cm-meter[data-device="dev-1-2"]')!;
    expect(off.getAttribute('data-status')).toBe('offline');
    expect(off.querySelector('.dg-hatch')).toBeTruthy();
    expect(off.querySelector('.cm-ico.bad')).toBeTruthy();
    expect(off.textContent).toContain('Offline');
    expect(off.querySelector('a.cm-link')!.getAttribute('aria-label')).toContain('offline');
    const ok = container.querySelector('.cm-meter[data-device="dev-1-1"]')!;
    expect(ok.querySelector('.dg-hatch')).toBeNull();
    expect(ok.querySelector('.cm-ico.ok')).toBeTruthy();
  });

  it('a meter sending only bad data is attention with its tag, not hatched offline', () => {
    const t = genTopology(1, 2, { now: NOW });
    const d = t.connections[0]!.devices[0]!;
    d.online = false;
    d.worstQuality = 'config_error';
    const { container } = r(
      <CommsDiagram model={buildCommsModel(t, new Map(), NOW)} onOpen={() => undefined} />,
    );
    const n = container.querySelector('.cm-meter[data-device="dev-1-1"]')!;
    expect(n.getAttribute('data-status')).toBe('attention');
    expect(n.querySelector('.dg-hatch')).toBeNull();
    expect(n.textContent).toContain('Config error');
  });

  it('the clipped name of a meter is available as a tooltip', () => {
    const { container } = r(<CommsDiagram model={model(1, 1)} onOpen={() => undefined} />);
    expect(container.querySelector('.cm-meter title')!.textContent).toContain('Meter 1.1');
  });

  it('labels each connection with its type and gives each type its own dash', () => {
    const t = genTopology(3, 1, { type: 'modbus_tcp', now: NOW });
    t.connections[1]!.type = 'modbus_rtu';
    t.connections[2]!.type = 'modbus_rtu_over_tcp';
    const { container } = r(
      <CommsDiagram model={buildCommsModel(t, new Map(), NOW)} onOpen={() => undefined} />,
    );
    const text = container.textContent ?? '';
    for (const l of ['Modbus TCP', 'Modbus RTU', 'RTU over TCP']) expect(text).toContain(l);
    const dashes = [...container.querySelectorAll('path[data-type]')].map(
      (p) => (p as SVGElement).style.strokeDasharray,
    );
    expect(new Set(dashes).size).toBe(3);
  });

  it('an offline connection keeps its type line style', () => {
    const t = genTopology(1, 2, { type: 'modbus_tcp', offline: () => true, now: NOW });
    t.connections[0]!.type = 'modbus_rtu';
    const { container } = r(
      <CommsDiagram model={buildCommsModel(t, new Map(), NOW)} onOpen={() => undefined} />,
    );
    const p = container.querySelector('path[data-type]') as SVGElement;
    expect(p.getAttribute('class')).toContain('bad');
    expect(p.style.strokeDasharray).toBe('2 4');
  });

  it('the fallback grouping (unknown type) uses a short tag and leaves the name room', () => {
    const m = model(2, 1);
    const { container } = r(<CommsDiagram model={m} onOpen={() => undefined} />);
    const text = [...container.querySelectorAll('text')].map((t) => t.textContent).join('|');
    expect(text).toContain('Type n/a');
    expect(text).not.toContain('Type not reported'); // drawn text only: the full wording is in the tooltip, legend and tree
    expect(m.connections[0]!.typeLabel).toBe('Type not reported');
    // the room for the name is at least that of the widest known tag, and several characters of a real name
    expect(titleRoom(GEO.WD.gw, 'Type n/a')).toBeGreaterThanOrEqual(
      titleRoom(GEO.WD.gw, 'Modbus TCP'),
    );
    expect(titleRoom(GEO.WD.gw, 'Type n/a')).toBeGreaterThan(80);
    expect(titleRoom(GEO.WD.gw, 'Type not reported')).toBeLessThan(60); // the old tag: why it was shortened
    const svgs = container.querySelectorAll('[data-testid^="comms-conn-"] svg');
    expect(Number(svgs[0]!.getAttribute('width'))).toBeGreaterThan(80);
  });

  it('an empty connection is neutral and does not degrade the collector', () => {
    const t = genTopology(1, 2, { now: NOW });
    t.connections.push({
      id: 'empty',
      type: 'unknown',
      endpoint: null,
      online: false,
      devices: [],
    });
    const m = buildCommsModel(t, new Map(), NOW);
    expect(m.collector.level).toBe('ok');
    const { container } = r(<CommsDiagram model={m} onOpen={() => undefined} />);
    const n = container.querySelector('[data-testid="comms-conn-empty"]')!;
    expect(n.getAttribute('data-level')).toBe('idle');
    expect(n.querySelector('.cm-ico.idle')).toBeTruthy();
  });

  // No wall-clock limit here (it failed on a busy PC): the time is checked alone by `pnpm bench`
  // (CommsDiagram.perf.test.ts). Here: one commit, no update loop, few elements per meter and in total.
  it('renders 200 meters in one commit with a fixed number of elements each', () => {
    const draw = (conns: number, per: number) => {
      const commits = vi.fn();
      const { container, unmount } = r(
        <Profiler id="comms" onRender={commits}>
          <CommsDiagram model={model(conns, per)} onOpen={() => undefined} />
        </Profiler>,
      );
      const out = {
        commits: commits.mock.calls.length,
        meters: container.querySelectorAll('.cm-meter').length,
        elements: container.querySelectorAll('*').length,
      };
      unmount();
      return out;
    };
    const small = draw(8, 5);
    const large = draw(8, 25);
    expect(large.meters).toBe(200);
    expect(large.commits).toBe(1);
    const perMeter = (large.elements - small.elements) / (large.meters - small.meters);
    expect(perMeter).toBeLessThanOrEqual(PER_METER);
    expect(large.elements).toBeLessThanOrEqual(200 * PER_METER + OTHER_ELEMENTS);
    expect(layoutOf(model(8, 25)).blocks).toHaveLength(8);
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

  it('each treeitem is named by its own row and owns its group', () => {
    render(<CommsTree model={model(1, 2)} onOpen={() => undefined} />);
    const server = screen.getAllByRole('treeitem')[0]!;
    expect(server.textContent).toContain('Diagram server');
    expect(server.textContent).not.toContain('Collector');
    const group = document.getElementById(server.getAttribute('aria-owns')!)!;
    expect(group.getAttribute('role')).toBe('group');
    expect(group.textContent).toContain('Collector');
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

  it('keeps a tab stop when the active node disappears (parent collapsed, or removed from the data)', () => {
    const m = model(1, 2);
    const { rerender } = render(<CommsTree model={m} onOpen={() => undefined} />);
    const stops = () => screen.getAllByRole('treeitem').filter((i) => i.tabIndex === 0);
    const dev = screen.getAllByRole('treeitem').find((i) => i.dataset.tid === 'dev:dev-1-2')!;
    fireEvent.focus(dev);
    expect(stops().map((i) => i.dataset.tid)).toEqual(['dev:dev-1-2']);
    // the meter leaves the data: the stop moves to its connection
    rerender(<CommsTree model={model(1, 1)} onOpen={() => undefined} />);
    expect(stops().map((i) => i.dataset.tid)).toEqual(['conn:conn-1']);
    // the connection collapses while a meter is the active node
    screen
      .getAllByRole('treeitem')
      .find((i) => i.dataset.tid === 'dev:dev-1-1')!
      .focus();
    fireEvent.keyDown(
      screen.getAllByRole('treeitem').find((i) => i.dataset.tid === 'conn:conn-1')!,
      {
        key: 'ArrowLeft',
      },
    );
    expect(stops()).toHaveLength(1);
  });
});
