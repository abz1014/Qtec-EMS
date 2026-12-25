import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { SavedReportPage } from './SavedReportsPage';

/** A sample-bodied run saved before the server engine: the legacy page cannot draw it. */
const PREVIEW_RUN = {
  schemaVersion: 1,
  template: 'demand_mdi',
  preview: true,
  preset: 'last_month',
  from: '2026-11-01T00:00:00+05:00',
  to: '2026-12-01T00:00:00+05:00',
  rollup: 'day',
  sourcesText: 'Main Incomer',
  generatedAt: '2026-12-01T09:00:00+05:00',
  generatedBy: 'Tester',
};

vi.mock('@/shared/library/useLibrary', () => ({
  useLibraryItem: () => ({ isPending: false, data: { name: 'Old demand run', doc: PREVIEW_RUN } }),
  useLibrary: vi.fn(),
  useDeleteLibraryItem: vi.fn(),
}));

describe('legacy saved report page', () => {
  it('offers the new look for a stored preview run', () => {
    render(
      <MemoryRouter initialEntries={['/saved-reports/r1']}>
        <Routes>
          <Route path="/saved-reports/:id" element={<SavedReportPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Open this report in the new look' })).toHaveAttribute(
      'href',
      '/saved-reports/r1?ui=v2',
    );
    expect(screen.queryByText('This report could not be opened')).toBeNull();
  });
});
