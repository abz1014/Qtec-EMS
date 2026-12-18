import type { CalendarRuleInput, CalendarRuleRecord } from '@qtech-ems/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { request } from '@/shared/api/client';

const jsonInit = (method: string, body?: unknown): RequestInit =>
  body === undefined
    ? { method }
    : { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } };

/** Add, change or delete a calendar rule of a site (admin); the calendar and today's figures refresh after each. */
export function useCalendarMutations(siteId: string) {
  const qc = useQueryClient();
  const base = `/settings/site/${encodeURIComponent(siteId)}/production-calendar`;
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['production-calendar'] });
    void qc.invalidateQueries({ queryKey: ['node-energy', 'today'] });
    void qc.invalidateQueries({ queryKey: ['overview'] });
  };
  const add = useMutation({
    mutationFn: (v: CalendarRuleInput) =>
      request<CalendarRuleRecord>(base, undefined, jsonInit('POST', v)),
    onSuccess: done,
  });
  const edit = useMutation({
    mutationFn: (v: CalendarRuleInput & { id: string }) =>
      request<CalendarRuleRecord>(`${base}/${v.id}`, undefined, jsonInit('PUT', v)),
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: (id: string) => request<void>(`${base}/${id}`, undefined, jsonInit('DELETE')),
    onSuccess: done,
  });
  return { add, edit, remove };
}
