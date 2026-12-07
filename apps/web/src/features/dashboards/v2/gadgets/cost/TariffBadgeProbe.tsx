import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { isTariffConfigured, type TariffDoc } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';

export const PREVIEW_BADGE = 'Preview — needs tariff setup';

/**
 * Renders nothing; tells the card (through `onChange`) whether to show the Preview badge beside its title.
 * The badge shows while no tariff rates are set (`GET /cost/tariff`, K1), exactly where the mockup draws it.
 * Mounted by the dashboard frame for gadget types that set `previewWhenTariffUnset`.
 */
export function TariffBadgeProbe({ onChange }: { onChange: (badge: string | undefined) => void }) {
  const q = useQuery({
    queryKey: ['cost', 'tariff'] as const,
    queryFn: ({ signal }) => request<TariffDoc>('/cost/tariff', undefined, { signal }),
    staleTime: 60_000,
  });
  const unset = q.data ? !isTariffConfigured(q.data) : false;
  useEffect(() => {
    onChange(unset ? PREVIEW_BADGE : undefined);
    return () => onChange(undefined);
  }, [unset, onChange]);
  return null;
}
