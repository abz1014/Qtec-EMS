import type { SecuritySettingsDto, SecuritySettingsUpdate } from '@qtech-ems/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/shared/api/client';

export const securityKey = ['settings', 'security'] as const;

export function useSecuritySettings() {
  return useQuery({
    queryKey: securityKey,
    queryFn: () => request<SecuritySettingsDto>('/settings/security'),
  });
}

export function useSaveSecurity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: SecuritySettingsUpdate) =>
      request<SecuritySettingsDto>('/settings/security', undefined, {
        method: 'PUT',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      }),
    onSuccess: (dto) => qc.setQueryData(securityKey, dto),
  });
}
