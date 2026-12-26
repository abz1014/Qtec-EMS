import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GadgetDoc } from '@qtech-ems/contracts';
import { resetMockEnergyGuard } from '@/shared/api/mock/handlers/energyGuard';
import { backend, wrap } from '@/features/setup/testBackend';
import { mockHierarchy } from '@/shared/api/mock/handlers/hierarchy';
import { HELD_KEY } from '@/shared/energyReview/queries';
import { useNodeEnergy } from '@/shared/api/energyQueries';
import { useDeviceEnergy } from '@/features/diagrams/v2/device/hooks';
import { ENERGY_GADGET_PERIOD, GadgetHeldNote } from './heldNote';

beforeEach(() => resetMockEnergyGuard());
afterEach(() => vi.unstubAllGlobals());

const gadget = (type: GadgetDoc['type'], sources: GadgetDoc['sources'] = []) =>
  ({ id: 'g1', type, title: 'T', sources }) as unknown as GadgetDoc;
const all = { deviceIds: null, groups: null };

describe('the note on a dashboard card', () => {
  it('covers energy gadgets only', () => {
    expect(ENERGY_GADGET_PERIOD.ranking).toBe('last_7d');
    expect(ENERGY_GADGET_PERIOD.line_profile).toBeUndefined();
    expect(ENERGY_GADGET_PERIOD.alarm_summary).toBeUndefined();
  });

  it('notes a held jump on the total of the card', async () => {
    const { qc } = backend('engineer');
    wrap(
      qc,
      <GadgetHeldNote g={gadget('ranking')} period="last_7d" cut={null} maximized sources={all} />,
    );
    expect(await screen.findByTestId('held-note')).toHaveTextContent('readings need review');
  });

  it('keeps to the meters picked for the card', async () => {
    const { qc } = backend('engineer');
    wrap(
      qc,
      <GadgetHeldNote
        g={gadget('carbon', [{ kind: 'device', id: 'mtr-12' }])}
        period="last_7d"
        cut={null}
        maximized
        sources={{ deviceIds: ['mtr-12'], groups: null }}
      />,
    );
    expect(await screen.findByTestId('held-note')).toHaveTextContent('(HVAC Plant, 800 kWh)');
  });

  // Energy by Area and the ranking by day draw the meters under the site: the main meter is in none of their figures
  it.each([
    ['heatmap', { view: 'by_area' }],
    ['ranking_by_day', {}],
  ] as const)('leaves the main meter out of a whole-site %s card', async (type, options) => {
    const { qc } = backend('engineer');
    wrap(
      qc,
      <GadgetHeldNote
        g={{ ...gadget(type), options }}
        period="last_30d"
        cut={null}
        maximized
        hierarchy={mockHierarchy()}
        sources={{ deviceIds: ['mtr-10'], groups: null }}
      />,
    );
    const note = await screen.findByTestId('held-note');
    expect(note).toHaveTextContent(
      '2 readings need review (Compressor Room, HVAC Plant, 9,800 kWh)',
    );
    expect(note).not.toHaveTextContent('Main Incomer');
  });

  // Production has its own total meter (mtr-11) and a meter under it (mtr-12)
  const nested = (retired: string[] = []) => {
    const h = mockHierarchy();
    const meter = (id: string, deviceId: string, isTotal: boolean) => ({
      ...h.nodes.find((n) => n.id === 'main')!,
      id,
      parentId: 'prod',
      name: id,
      deviceId,
      isTotal,
    });
    return {
      ...h,
      nodes: [
        ...h.nodes.filter((n) => ['site1', 'grid', 'tx1', 'main', 'prod'].includes(n.id)),
        meter('p-total', 'mtr-11', true),
        meter('p-sub', 'mtr-12', false),
      ],
      retired: retired.map((id) => ({ id, name: id, nodeId: 'p-sub', enabled: false })),
    } as unknown as ReturnType<typeof mockHierarchy>;
  };
  const card = (type: 'heatmap' | 'ranking_by_day', hierarchy: ReturnType<typeof nested>) => {
    const { qc } = backend('engineer');
    wrap(
      qc,
      <GadgetHeldNote
        g={{ ...gadget(type), options: { view: 'by_area' } }}
        period="last_30d"
        cut={null}
        maximized
        hierarchy={hierarchy}
        sources={{ deviceIds: ['mtr-10'], groups: null }}
      />,
    );
    return screen.findByTestId('held-note');
  };

  it('Energy by Area reads an area by its total meter, the ranking by day by the meters below', async () => {
    expect(await card('heatmap', nested())).toHaveTextContent('(Compressor Room, 9,000 kWh)');
  });

  it('the ranking by day names the meter below, not the area total', async () => {
    expect(await card('ranking_by_day', nested())).toHaveTextContent('(HVAC Plant, 800 kWh)');
  });

  it('a retired meter of an area is in none of its figures', async () => {
    const h = nested(['mtr-12']);
    const plain = {
      ...h,
      nodes: h.nodes.map((n) => (n.id === 'p-total' ? { ...n, isTotal: false } : n)),
    };
    const note = await card('heatmap', plain);
    expect(note).toHaveTextContent('(Compressor Room, 9,000 kWh)');
    expect(note).not.toHaveTextContent('HVAC');
  });
});

describe('the note leaves a card only with the figures (C-1)', () => {
  const json = (b: unknown, status = 200) =>
    new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

  /** A card of a closed period, which by itself is never read again. */
  const FROM = '2026-01-01T00:00:00+05:00';
  const TO = '2026-01-02T00:00:00+05:00';
  const useCardFigure = () =>
    (
      useNodeEnergy({ tagKey: 'e_act_del', from: FROM, to: TO, grain: 'day' }).data as
        { total?: number } | undefined
    )?.total;
  // the device page, Energy & Demand
  const useDeviceFigure = () =>
    useDeviceEnergy('mtr-12', 'e_act_del', FROM, TO).data?.total ?? undefined;

  /** A figure that never loaded, as a card whose own read fails. */
  function Broken() {
    useNodeEnergy({ tagKey: 'e_react_del', from: FROM, to: TO, grain: 'day' });
    return null;
  }

  function Card({ useFigure }: { useFigure: () => number | undefined }) {
    const total = useFigure();
    return (
      <>
        <output>{total}</output>
        <Broken />
        <GadgetHeldNote
          g={gadget('carbon', [{ kind: 'device', id: 'mtr-12' }])}
          period="last_7d"
          cut={null}
          maximized
          sources={{ deviceIds: ['mtr-12'], groups: null }}
        />
      </>
    );
  }

  it.each([
    ['a card of a closed period', useCardFigure],
    ['the device page', useDeviceFigure],
  ])(
    '%s: the energy is read again, and the note stays until it has it',
    async (_what, useFigure) => {
      let counted = false;
      let fail = true;
      let answer: (() => void) | undefined;
      let energyAsked = 0;
      const figures = (total: number) => ({
        total,
        devices: [{ deviceId: 'mtr-12', total, complete: true }],
        nodes: [],
      });
      const { qc } = backend('engineer', (_m, path, _b, _h, url) => {
        if (path === '/energy/nodes' && url.searchParams.get('tagKey') === 'e_react_del')
          return json({ message: 'boom' }, 500);
        if (path === '/energy/nodes') {
          energyAsked++;
          if (!counted) return json(figures(13248));
          if (fail) return json({ message: 'boom' }, 500);
          return new Promise<Response>((r) => {
            answer = () => r(json(figures(13654)));
          }) as unknown as Response;
        }
        if (counted && (path === '/energy-guard/held' || path === '/energy-guard/reviews'))
          return json({ items: [], total: 0, page: 1, pageSize: 200 });
        return undefined;
      });
      wrap(qc, <Card useFigure={useFigure} />);
      expect(await screen.findByTestId('held-note')).toHaveTextContent('HVAC Plant');
      await screen.findByText('13248');

      counted = true;
      await qc.refetchQueries({ queryKey: [HELD_KEY] });
      await waitFor(() => expect(energyAsked).toBe(2));
      // the energy could not be read: the note stays with the old figure
      expect(screen.getByTestId('held-note')).toBeInTheDocument();

      fail = false;
      await qc.refetchQueries({ queryKey: [HELD_KEY] });
      await waitFor(() => expect(answer).toBeDefined());
      expect(screen.getByTestId('held-note')).toBeInTheDocument();
      expect(screen.getByText('13248')).toBeInTheDocument();
      answer!();
      await screen.findByText('13654');
      await waitFor(() => expect(screen.queryByTestId('held-note')).toBeNull());
    },
  );
});
