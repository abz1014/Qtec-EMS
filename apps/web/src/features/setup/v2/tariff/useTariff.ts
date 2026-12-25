import {
  siteMidnight,
  siteParts,
  toSiteIso,
  type CostResponse,
  type TariffChangePreview,
  type TariffDoc,
  type TariffVersion,
  type TariffVersionList,
} from '@qtech-ems/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { errorText } from '@/features/account/errors';
import { ApiError, request } from '@/shared/api/client';

export const tariffKey = ['cost', 'tariff'] as const;

/** Calendar last month in site time (PKT), `[from, to)`. */
export function lastMonthRange(now: number = Date.now()) {
  const p = siteParts(now);
  const from = siteMidnight(p.y, p.m - 1, 1);
  const to = siteMidnight(p.y, p.m, 1);
  return { from, to, fromIso: toSiteIso(from), toIso: toSiteIso(to) };
}

export function useTariff() {
  return useQuery({ queryKey: tariffKey, queryFn: () => request<TariffDoc>('/cost/tariff') });
}

export function useSaveTariff() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (doc: TariffDoc) =>
      request<TariffDoc>('/cost/tariff', undefined, {
        method: 'PUT',
        body: JSON.stringify(doc),
        headers: { 'Content-Type': 'application/json' },
      }),
    onSuccess: (doc) => {
      qc.setQueryData(tariffKey, doc);
      // Cost gadgets and the preview line recompute with the new rates.
      void qc.invalidateQueries({ queryKey: ['cost'] });
    },
  });
}

/** Cost of last month with the stored tariff (`GET /cost`, site total meter). */
export function useLastMonthCost(enabled: boolean) {
  const r = useMemo(() => lastMonthRange(), []);
  const q = useQuery({
    queryKey: ['cost', 'last-month', r.fromIso, r.toIso],
    queryFn: () => request<CostResponse>('/cost', { from: r.fromIso, to: r.toIso, grain: 'total' }),
    enabled,
  });
  return { ...q, range: r };
}

export const tariffVersionsKey = ['cost', 'tariff', 'versions'] as const;

/** The JSON header only goes with a body: the server answers 400 to a Content-Type with no body (a DELETE). */
const jsonInit = (method: string, body?: unknown): RequestInit =>
  body === undefined
    ? { method }
    : { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } };

/** Tariff versions (C-3). SQL Server answers 501: the page then has the one-step save and no history. */
export function useTariffVersions() {
  return useQuery({
    queryKey: tariffVersionsKey,
    queryFn: () => request<TariffVersionList>('/cost/tariff/versions'),
    retry: false,
  });
}

/** One change of the versions, as the preview and the save take it. */
export interface VersionChange {
  action: 'create' | 'update' | 'delete';
  id?: string;
  effectiveFrom?: string | null;
  tariff?: TariffDoc;
}

/** The preview; a large site answers in stages, so ask until it is whole and report how far it is. */
export async function previewChange(
  change: VersionChange,
  revision: string,
  onProgress: (p: { done: number; total: number }) => void,
  /** True once nobody waits for the answer any more: no further stages are asked for. */
  dropped: () => boolean,
): Promise<TariffChangePreview> {
  for (;;) {
    const preview = await request<TariffChangePreview>(
      '/cost/tariff/versions/preview',
      undefined,
      jsonInit('POST', { ...change, revision }),
    );
    if (!preview.pending || dropped()) return preview;
    onProgress(preview.pending);
    await new Promise((done) => setTimeout(done, 0));
  }
}

/** Save a change. `confirm` is the token of the preview the user accepted. */
export function saveChange(
  { action, id, effectiveFrom, tariff }: VersionChange,
  revision: string,
  confirm: string | null,
) {
  const token = confirm ? { confirm } : {};
  if (action === 'delete') {
    return request<void>(`/cost/tariff/versions/${id}`, { revision, ...token }, jsonInit('DELETE'));
  }
  const body = { effectiveFrom, tariff, revision, ...token };
  return request<TariffVersion>(
    action === 'create' ? '/cost/tariff/versions' : `/cost/tariff/versions/${id}`,
    undefined,
    jsonInit(action === 'create' ? 'POST' : 'PUT', body),
  );
}

/**
 * Preview, confirm, save. `start` saves at once when nothing needs a confirmation, else it holds the preview for the
 * user. A 409 (another administrator, or new readings) keeps the change and shows a fresh preview with the reason.
 */
export function useTariffChange(revision: string, onSaved: () => void) {
  const qc = useQueryClient();
  /** The revision the user's form was opened on; renewed after a 409. */
  const [seen, setSeen] = useState(revision);
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
  const [review, setReview] = useState<{ key: string; preview: TariffChangePreview } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  /** Counts the previews: an older one stops asking when a newer one starts, on Back, or when the form closes. */
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current += 1;
    },
    [],
  );
  const look = (change: VersionChange, rev: string) => {
    setProgress(null);
    const mine = (latest.current += 1);
    return previewChange(change, rev, setProgress, () => latest.current !== mine);
  };

  const refreshAll = () => qc.invalidateQueries({ queryKey: ['cost'] });
  const save = async (change: VersionChange, rev: string, confirm: string | null) => {
    setBusy('save');
    await saveChange(change, rev, confirm);
    setReview(null);
    await refreshAll();
    onSaved();
  };
  const refused = async (change: VersionChange, err: unknown) => {
    setError(errorText(err));
    setReview(null);
    if (!(err instanceof ApiError) || err.status !== 409) return;
    const list = await request<TariffVersionList>('/cost/tariff/versions');
    qc.setQueryData(tariffVersionsKey, list);
    setSeen(list.revision);
    void refreshAll();
    try {
      const preview = await look(change, list.revision);
      setReview({ key: JSON.stringify(change), preview });
    } catch (again) {
      setError(errorText(again));
    }
  };
  const run = async (change: VersionChange, step: () => Promise<void>) => {
    setError(null);
    try {
      await step();
    } catch (err) {
      await refused(change, err).catch((e: unknown) => setError(errorText(e)));
    } finally {
      setBusy(null);
    }
  };

  return {
    busy,
    error,
    /** The line to show while the months are worked out. */
    working:
      'Working out which months change...' +
      (progress ? ` ${progress.done} of ${progress.total} done.` : ''),
    /** The preview of exactly this change, or null. */
    reviewOf: (change: VersionChange | null) =>
      change && review?.key === JSON.stringify(change) ? review.preview : null,
    start: (change: VersionChange) =>
      run(change, async () => {
        setBusy('preview');
        const preview = await look(change, seen);
        if (preview.pending) return;
        if (preview.confirmRequired) setReview({ key: JSON.stringify(change), preview });
        else await save(change, seen, null);
      }),
    /** Preview only (delete: the row asks before anything is sent). `rev` is what the user is looking at now. */
    ask: (change: VersionChange, rev: string) => {
      setSeen(rev);
      setReview(null);
      return run(change, async () => {
        setBusy('preview');
        const preview = await look(change, rev);
        setReview({ key: JSON.stringify(change), preview });
      });
    },
    confirm: (change: VersionChange, preview: TariffChangePreview) =>
      run(change, () => save(change, seen, preview.confirm)),
    cancel: () => {
      latest.current += 1;
      setReview(null);
      setError(null);
    },
  };
}
