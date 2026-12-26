import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { NodeEnergy } from '@qtech-ems/contracts';
import { StoppedNotes } from './shared';

/** The "was retired" line of the ranking and flow cards names only meters of the picked areas (F-11). */
describe('StoppedNotes', () => {
  const stops = (name: string) =>
    `${name} was retired on 10 Nov 07:00; nothing is counted for it after that.`;
  const node = (nodeId: string, parentId: string | null, name: string, isTotal = false) => ({
    nodeId,
    parentId,
    name,
    kind: isTotal ? 'meter' : 'area',
    deviceId: isTotal ? nodeId : null,
    isTotal,
  });
  const energy = {
    nodes: [
      node('site', null, 'Plant'),
      node('one', 'site', 'One'),
      node('m1', 'one', 'Main one', true),
      node('two', 'site', 'Two'),
      node('m2', 'two', 'Main two', true),
    ],
    warnings: [stops('Main one'), stops('Main two'), 'another warning'],
  } as unknown as NodeEnergy;

  it('names the meters of the picked area only', () => {
    render(<StoppedNotes node={energy} picked={[{ id: 'two' }]} />);
    expect(screen.getByTestId('stopped-note').textContent).toBe(stops('Main two'));
  });

  it('names them all with nothing picked', () => {
    render(<StoppedNotes node={energy} picked={null} />);
    expect(screen.getByTestId('stopped-note').textContent).toBe(
      `${stops('Main one')} ${stops('Main two')}`,
    );
  });
});
