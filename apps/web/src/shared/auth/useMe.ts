import { useQuery } from '@tanstack/react-query';
import { hasPermission, type Permission, type Role } from '@qtech-ems/contracts';
import { api } from '@/shared/api/client';

export const meKey = ['me'] as const;

/** GET /auth/me, cached. Roles and permissions come from the API (single definition in contracts). */
export function useMe() {
  return useQuery({
    queryKey: meKey,
    queryFn: ({ signal }) => api.me(signal),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** What the current user may do. `ready` is false until /auth/me answered; everything is denied until then. */
export function useCan() {
  const { data, isSuccess } = useMe();
  const role: Role | null = data ? (data.user.role as Role) : null;
  return {
    ready: isSuccess,
    role,
    can: (p: Permission) => (role ? hasPermission(role, p) : false),
  };
}
