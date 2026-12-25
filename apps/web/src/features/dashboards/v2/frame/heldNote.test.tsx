import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GadgetDoc } from '@qtech-ems/contracts';
import { resetMockEnergyGuard } from '@/shared/api/mock/handlers/energyGuard';
import { backend, wrap } from '@/features/setup/testBackend';
import { mockHierarchy } from '@/shared/api/mock/handlers/hierarchy';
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
});
