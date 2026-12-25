import type { TariffChangePreview } from '@qtech-ems/contracts';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ChangeReview } from './ChangeReview';

const preview: TariffChangePreview = {
  confirmRequired: true,
  confirm: 't',
  asOf: '2026-12-01T00:00:00+05:00',
  noCostAfter: true,
  months: [
    {
      month: '2026-11',
      soFar: false,
      incomplete: true,
      old: { energy: 100, mdi: null, fixed: 50, total: 150 },
      new: { energy: 80, mdi: null, fixed: 75, total: 155 },
    },
  ],
};
const cells = (label: string) =>
  [...screen.getByRole('cell', { name: label }).closest('tr')!.querySelectorAll('td')].map(
    (td) => td.textContent,
  );

describe('ChangeReview', () => {
  it('shows old, new and signed difference, a dash for no figure, the warnings, and takes the focus', () => {
    render(<ChangeReview preview={preview} intent="save" />);
    expect(cells('Energy')).toEqual(['Energy', '100', '80', '-20']);
    expect(cells('MDI charge')).toEqual(['MDI charge', '—', '—', '—']);
    expect(cells('Fixed charge')).toEqual(['Fixed charge', '50', '75', '+25']);
    expect(screen.getByRole('rowheader')).toHaveTextContent('November 2026 incomplete data');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'After this no energy cost is shown any more, because no energy rates are left.',
    );
    expect(screen.getByText(/Nothing is saved yet/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Months that change' })).toHaveFocus();
  });

  it('a delete says nothing is deleted yet, and when no month changes', () => {
    render(
      <ChangeReview
        preview={{ ...preview, months: [], noCostAfter: false, confirmRequired: false }}
        intent="delete"
      />,
    );
    expect(screen.getByText(/Nothing is deleted yet/)).toBeInTheDocument();
    expect(screen.getByText(/No past month changes/)).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText(/Amounts are in PKR/)).toBeNull();
  });
});
