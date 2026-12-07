import { useQuery } from '@tanstack/react-query';
import { isTariffConfigured, type TariffDoc } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';

export const PREVIEW_BADGE = 'Preview — needs tariff setup';

/**
 * The Preview badge text for a cost gadget's card header while no tariff rates are set (`GET /cost/tariff`,
 * K1), where the mockup draws it; undefined otherwise or while disabled. The query key sits under `['cost']`
 * so K2's invalidation reaches it.
 */
export function useTariffPreviewBadge(enabled: boolean): string | undefined {
  const q = useQuery({
    queryKey: ['cost', 'tariff'] as const,
    queryFn: ({ signal }) => request<TariffDoc>('/cost/tariff', undefined, { signal }),
    enabled,
    staleTime: 60_000,
  });
  return enabled && q.data && !isTariffConfigured(q.data) ? PREVIEW_BADGE : undefined;
}
