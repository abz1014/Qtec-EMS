import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { OneLineEntry } from './OneLineEntry';

describe('OneLineEntry', () => {
  it('has the page h1 "One-line Diagram" (the card title is an h2)', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <OneLineEntry />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('heading', { level: 1, hidden: true }).textContent).toBe(
      'One-line Diagram',
    );
  });
});
