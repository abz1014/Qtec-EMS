import { fireEvent, render, screen } from '@testing-library/react';
import { useMemo, useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { GadgetCard, useGadgetCsv } from './index';

function Body({ ready }: { ready: boolean }) {
  const csv = useMemo(() => (ready ? { headers: ['a'], rows: [[1]] } : null), [ready]);
  useGadgetCsv(csv);
  return <div>body</div>;
}
function Harness() {
  const [ready, setReady] = useState(false);
  return (
    <MemoryRouter>
      <button onClick={() => setReady(true)}>load</button>
      <GadgetCard title="T">{() => <Body ready={ready} />}</GadgetCard>
    </MemoryRouter>
  );
}

describe('useGadgetCsv', () => {
  it('keeps Export CSV disabled until the body reports data', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Gadget menu' }));
    expect(screen.getByRole('menuitem', { name: 'Export CSV' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByText('load'));
    // the menu re-renders with the reported data
    expect(await screen.findByRole('menuitem', { name: 'Export CSV' })).toHaveProperty(
      'disabled',
      false,
    );
  });
});
