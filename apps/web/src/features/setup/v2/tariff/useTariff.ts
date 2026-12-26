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
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { errorText } from '@/features/account/errors';
import { ApiError, NoNetworkError, request } from '@/shared/api/client';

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

/** Everything priced with the tariff: cost queries and the reports' cost. */
const refreshCost = (qc: QueryClient) =>
  Promise.all([['cost'], ['report-cost']].map((queryKey) => qc.invalidateQueries({ queryKey })));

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
      // Cost gadgets, the preview line and the reports recompute with the new rates.
      void refreshCost(qc);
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

/** The versions, or `oneStep` for SQL Server (501): no versions there, the page has the one-step save. */
export type Versions = TariffVersionList & { oneStep?: boolean };

/**
 * Tariff versions (C-3). The 501 is an answer, not an error: as data it stays on screen while the query is read again,
 * so the one-step form is not taken away under the user's hands.
 */
export function useTariffVersions() {
  return useQuery({
    queryKey: tariffVersionsKey,
    queryFn: async (): Promise<Versions> => {
      try {
        return await request<TariffVersionList>('/cost/tariff/versions');
      } catch (err) {
        if (err instanceof ApiError && err.status === 501)
          return { versions: [], revision: '', oneStep: true };
        throw err;
      }
    },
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

const NO_ANSWER =
  'The server did not answer. The rates may have been saved. Check the rate history before you try again.';
const FIRST_TAKEN =
  'Someone else saved the first rates while you were typing. Nothing of yours was saved.';
const DELETED =
  'Someone else deleted these rates while you were working on them. Nothing was saved. Your figures are still here: press Cancel, or add them as new rates from a date.';
const ALREADY_DELETED = 'Someone else deleted these rates already. Nothing more was changed.';

/** A save that failed without a clear refusal: it may have been stored. */
class NoAnswer extends Error {}

/**
 * Preview, confirm, save. `start` saves at once when nothing needs a confirmation, else it holds the preview for the
 * user. A 409 (another administrator, or new readings) keeps the change and shows a fresh preview with the reason.
 */
export function useTariffChange(
  revision: string,
  onSaved: () => void,
  /** Another administrator took away what the change was for: the first version, or the edited one. */
  onLost?: (why: 'first-taken' | 'deleted', message: string) => void,
) {
  const qc = useQueryClient();
  /** The revision the user's form was opened on; renewed after a 409. */
  const [seen, setSeen] = useState(revision);
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
  const [review, setReview] = useState<{ key: string; preview: TariffChangePreview } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  /**
   * Counts the runs: an older one stops asking, and no longer touches the screen, when a newer one starts, on Back or
   * Keep, or when the form closes.
   */
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current += 1;
    },
    [],
  );
  /** The preview, or null when nobody waits for it any more. */
  const look = async (change: VersionChange, rev: string, mine: number) => {
    setProgress(null);
    const dropped = () => latest.current !== mine;
    const preview = await previewChange(change, rev, setProgress, dropped);
    return dropped() || preview.pending ? null : preview;
  };

  const save = async (change: VersionChange, rev: string, confirm: string | null) => {
    setBusy('save');
    try {
      await saveChange(change, rev, confirm);
    } catch (err) {
      // a 4xx says nothing was saved; anything else (no connection, 5xx) does not
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) throw err;
      if (err instanceof NoNetworkError) throw err;
      throw new NoAnswer();
    }
    setReview(null);
    await refreshCost(qc);
    onSaved();
  };
  const refused = async (change: VersionChange, err: unknown, mine: number, again = false) => {
    setReview(null);
    if (err instanceof NoAnswer) {
      setError(NO_ANSWER);
      await refreshCost(qc);
      return;
    }
    setError(errorText(err));
    if (!(err instanceof ApiError) || err.status !== 409) return;
    const list = await request<TariffVersionList>('/cost/tariff/versions');
    const gone = !!change.id && !list.versions.some((v) => v.id === change.id);
    const taken = change.action === 'create' && !change.effectiveFrom && list.versions.length > 0;
    // tell the page first: the new list takes the form or the row away
    if (taken) onLost?.('first-taken', FIRST_TAKEN);
    if (gone && change.action === 'update') onLost?.('deleted', DELETED);
    if (gone) setError(change.action === 'delete' ? ALREADY_DELETED : DELETED);
    qc.setQueryData(tariffVersionsKey, list);
    setSeen(list.revision);
    void refreshCost(qc);
    if (gone || taken) return;
    // a large site: the months are worked out in stages again, and the page shows how far it is
    setBusy('preview');
    try {
      const preview = await look(change, list.revision, mine);
      if (preview) setReview({ key: JSON.stringify(change), preview });
    } catch (next) {
      if (latest.current !== mine) return;
      // someone saved while the months were worked out: read the list again and ask once more, once only
      if (!again && next instanceof ApiError && next.status === 409) {
        await refused(change, next, mine, true);
      } else setError(errorText(next));
    }
  };
  const run = async (change: VersionChange, step: (mine: number) => Promise<void>) => {
    const mine = (latest.current += 1);
    setError(null);
    try {
      await step(mine);
    } catch (err) {
      if (latest.current === mine)
        await refused(change, err, mine).catch((e: unknown) => setError(errorText(e)));
    } finally {
      if (latest.current === mine) setBusy(null);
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
      run(change, async (mine) => {
        setBusy('preview');
        const preview = await look(change, seen, mine);
        if (!preview) return;
        if (preview.confirmRequired) setReview({ key: JSON.stringify(change), preview });
        else await save(change, seen, null);
      }),
    /** Preview only (delete: the row asks before anything is sent). `rev` is what the user is looking at now. */
    ask: (change: VersionChange, rev: string) => {
      setSeen(rev);
      setReview(null);
      return run(change, async (mine) => {
        setBusy('preview');
        const preview = await look(change, rev, mine);
        if (preview) setReview({ key: JSON.stringify(change), preview });
      });
    },
    confirm: (change: VersionChange, preview: TariffChangePreview) =>
      run(change, () => save(change, seen, preview.confirm)),
    cancel: () => {
      latest.current += 1;
      setBusy(null);
      setReview(null);
      setError(null);
    },
    /** The form changed: the months shown are no longer of what is typed. */
    forget: () => {
      setReview(null);
      setError(null);
    },
  };
}
