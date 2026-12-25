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
  // The result is told only once the table shows what is stored: Edit or Delete pressed then starts from that.
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['node-energy', 'today'] });
    void qc.invalidateQueries({ queryKey: ['overview'] });
    return qc.invalidateQueries({ queryKey: ['production-calendar'] });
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
    // the table shows what is stored now
    onError: done,
  });
  const remove = useMutation({
    mutationFn: ({ id, was }: { id: string; was: CalendarRuleInput['was'] }) =>
      request<void>(`${base}/${id}`, undefined, jsonInit('DELETE', { was })),
    onSuccess: done,
    onError: done,
  });
  return { add, edit, remove };
}

/** Save the week-start day of a site (1 = Monday to 7 = Sunday); every screen that reads the calendar refreshes. */
export function useWeekStartMutation(siteId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (weekStartDay: number) =>
      request<{ weekStartDay: number }>(
        `/settings/site/${encodeURIComponent(siteId)}/week-start`,
        undefined,
        jsonInit('PUT', { weekStartDay }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['production-calendar'] }),
  });
}
